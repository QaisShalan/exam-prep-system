import { Prisma } from "@prisma/client";
import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import pdfParse from "pdf-parse";
import { env } from "../../config/env";
import { prisma } from "../../db/client";
import { AuthUser } from "../auth/auth.middleware";
import { HttpError, NotFoundError } from "../../utils/httpErrors";
import { courseService } from "../courses/course.service";

/* =========================
   TYPES
========================= */

type AiAction = "SUMMARY" | "NOTES" | "QUIZ" | "CHAT" | "QUIZ_CHECK";

type FileWithCourse = Prisma.FileGetPayload<{
  include: { course: { select: { title: true } } };
}>;

type FileForText = Pick<
  FileWithCourse,
  "id" | "fileName" | "mimeType" | "storagePath"
>;

type AiOutput = {
  output: string;
  fileId?: string;
  courseId?: string;
  source: "file" | "library" | "course";
  quizId?: string;
};

type QuizAnswer = {
  index: number;
  correctOption: string;
  explanation?: string;
};

type QuizRecord = {
  id: string;
  source: "file" | "library" | "course";
  courseId?: string;
  fileId?: string;
  createdAt: number;
  questionsText: string;
  answers: QuizAnswer[];
};

type ContextResult = {
  content?: string;
  noteCount: number;
  fileCount: number;
  courseTitle?: string;
};

type GeminiPart = { text?: string };
type GeminiResponse = {
  candidates?: { content?: { parts?: GeminiPart[] } }[];
};

/* =========================
   CONSTANTS
========================= */

const GEMINI_MODEL = process.env.AI_MODEL || "gemini-2.0-flash";
const GEMINI_BASE_URL =
  "https://generativelanguage.googleapis.com/v1beta/models";

const MAX_CONTEXT_CHARS = 24000;
const MAX_ITEM_CHARS = 3000;
const MAX_FILES = 12;
const MAX_NOTES = 24;
const QUIZ_TTL_MS = 60 * 60 * 1000;

const OUT_OF_SCOPE_MESSAGE =
  "This question cannot be answered using the uploaded course materials.";
const AI_UNAVAILABLE_MESSAGE = "AI service temporarily unavailable.";

const DEFAULT_TIMEOUT_MS = 15000;
const rawTimeout = Number(process.env.AI_TIMEOUT_MS);
const GEMINI_TIMEOUT_MS =
  Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_TIMEOUT_MS;

/* =========================
   HELPERS
========================= */

const extractGeminiText = (data: GeminiResponse): string => {
  const parts =
    data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "") ?? [];
  return parts.join("").trim();
};

/* =========================
   SERVICE
========================= */

export class AiService {
  private readonly uploadDir = path.resolve(env.UPLOAD_DIR);
  private readonly quizStore = new Map<string, QuizRecord>();

  constructor() {
    const hasKey = Boolean(env.GOOGLE_API_KEY);
    console.info(
      `[AI] Gemini configured=${hasKey ? "yes" : "no"} model=${GEMINI_MODEL} timeoutMs=${GEMINI_TIMEOUT_MS}`
    );
  }

  /* ========= PUBLIC ========= */

  async listFilesForUser(user: AuthUser) {
    return prisma.file.findMany({
      where: { uploaderId: user.id },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        fileName: true,
        mimeType: true,
        fileSizeBytes: true,
        createdAt: true,
        courseId: true,
      },
    });
  }

  async summarize(user: AuthUser, fileId: string): Promise<AiOutput> {
    return this.runForFile(user, fileId, "SUMMARY", (content) =>
      this.summaryPrompt(content)
    );
  }

  async generateNotes(user: AuthUser, fileId: string): Promise<AiOutput> {
    return this.runForFile(user, fileId, "NOTES", (content) =>
      this.notesPrompt(content)
    );
  }

  async generateQuiz(user: AuthUser, fileId: string): Promise<AiOutput> {
    const content = await this.buildFileContext(user, fileId);
    const fileCount = content ? 1 : 0;

    this.logRequest(user.id, "QUIZ", {
      scope: "file",
      fileId,
      fileCount,
    });

    const result = await this.buildQuizOutput(content, {
      source: "file",
      fileId,
    });

    this.logResponse(user.id, "QUIZ", result.output);
    return result;
  }

  async summarizeCourse(user: AuthUser, courseId: string): Promise<AiOutput> {
    return this.runForCourse(user, courseId, "SUMMARY", (content) =>
      this.summaryPrompt(content)
    );
  }

  async generateNotesForCourse(
    user: AuthUser,
    courseId: string
  ): Promise<AiOutput> {
    return this.runForCourse(user, courseId, "NOTES", (content) =>
      this.notesPrompt(content)
    );
  }

  async generateQuizForCourse(
    user: AuthUser,
    courseId: string
  ): Promise<AiOutput> {
    const { content, noteCount, fileCount } = await this.buildCourseContext(
      user,
      courseId
    );

    this.logRequest(user.id, "QUIZ", {
      scope: "course",
      courseId,
      noteCount,
      fileCount,
    });

    const result = await this.buildQuizOutput(content, {
      source: "course",
      courseId,
    });

    this.logResponse(user.id, "QUIZ", result.output);
    return result;
  }

  async chat(
    user: AuthUser,
    courseId: string,
    message: string
  ): Promise<AiOutput> {
    const { content, noteCount, fileCount } = await this.buildCourseContext(
      user,
      courseId
    );

    this.logRequest(user.id, "CHAT", {
      scope: "course",
      courseId,
      noteCount,
      fileCount,
    });

    if (!content) {
      const output = OUT_OF_SCOPE_MESSAGE;
      this.logResponse(user.id, "CHAT", output);
      return { output, source: "course", courseId };
    }

    const output = await this.generateWithGemini(
      this.chatPrompt(content, message)
    );
    this.logResponse(user.id, "CHAT", output);
    return { output, source: "course", courseId };
  }

  async checkQuizAnswers(
    user: AuthUser,
    courseId: string,
    quizText: string,
    answersText: string,
    quizId?: string
  ): Promise<AiOutput> {
    const { content, noteCount, fileCount } = await this.buildCourseContext(
      user,
      courseId
    );

    this.logRequest(user.id, "QUIZ_CHECK", {
      scope: "course",
      courseId,
      noteCount,
      fileCount,
    });

    if (!content) {
      const output = OUT_OF_SCOPE_MESSAGE;
      this.logResponse(user.id, "QUIZ_CHECK", output);
      return { output, source: "course", courseId };
    }

    if (quizId) {
      const record = this.getQuizRecord(quizId);
      if (!record) {
        const output = "Quiz session expired. Generate a new quiz to check answers.";
        this.logResponse(user.id, "QUIZ_CHECK", output);
        return { output, source: "course", courseId };
      }

      if (record.courseId && record.courseId !== courseId) {
        const output = "Quiz does not match the selected course.";
        this.logResponse(user.id, "QUIZ_CHECK", output);
        return { output, source: "course", courseId };
      }

      const output = this.evaluateQuizRecord(record, answersText);
      this.logResponse(user.id, "QUIZ_CHECK", output);
      return { output, source: "course", courseId };
    }

    const output = await this.generateWithGemini(
      this.quizCheckPrompt(content, quizText, answersText)
    );
    this.logResponse(user.id, "QUIZ_CHECK", output);
    return { output, source: "course", courseId };
  }

  async summarizeLibrary(user: AuthUser): Promise<AiOutput> {
    const { content, noteCount, fileCount } = await this.buildLibraryContext(
      user
    );

    this.logRequest(user.id, "SUMMARY", {
      scope: "library",
      noteCount,
      fileCount,
    });

    const output = content
      ? await this.generateWithGemini(this.summaryPrompt(content))
      : this.emptyMessage();

    this.logResponse(user.id, "SUMMARY", output);
    return { output, source: "library" };
  }

  async generateNotesFromLibrary(user: AuthUser): Promise<AiOutput> {
    const { content, noteCount, fileCount } = await this.buildLibraryContext(
      user
    );

    this.logRequest(user.id, "NOTES", {
      scope: "library",
      noteCount,
      fileCount,
    });

    const output = content
      ? await this.generateWithGemini(this.notesPrompt(content))
      : this.emptyMessage();

    this.logResponse(user.id, "NOTES", output);
    return { output, source: "library" };
  }

  async generateQuizFromLibrary(user: AuthUser): Promise<AiOutput> {
    const { content, noteCount, fileCount } = await this.buildLibraryContext(
      user
    );

    this.logRequest(user.id, "QUIZ", {
      scope: "library",
      noteCount,
      fileCount,
    });

    const result = await this.buildQuizOutput(content, {
      source: "library",
    });

    this.logResponse(user.id, "QUIZ", result.output);
    return result;
  }

  /* ========= GEMINI ========= */

  private async generateWithGemini(prompt: string): Promise<string> {
    const apiKey = this.ensureApiKey();

    const url = `${GEMINI_BASE_URL}/${encodeURIComponent(
      GEMINI_MODEL
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);

    try {
      console.info("[AI] Gemini request started");

      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [{ text: prompt }],
            },
          ],
        }),
        signal: controller.signal,
      });

      const raw = await response.text();

      if (!response.ok) {
        console.warn(`[AI] Gemini API error status=${response.status}`);
        throw new HttpError(503, AI_UNAVAILABLE_MESSAGE);
      }

      console.info("[AI] Gemini request succeeded");

      const data = JSON.parse(raw) as GeminiResponse;
      return extractGeminiText(data) || "AI response was empty.";
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (this.isTimeoutError(error)) {
        console.warn("[AI] Gemini request timeout");
        throw new HttpError(503, AI_UNAVAILABLE_MESSAGE);
      }
      console.warn("[AI] Gemini request failed", {
        name: (error as any)?.name,
        code: (error as any)?.code,
      });
      throw new HttpError(503, AI_UNAVAILABLE_MESSAGE);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private ensureApiKey() {
    if (!env.GOOGLE_API_KEY) {
      throw new HttpError(
        503,
        "AI service not configured. Missing GOOGLE_API_KEY."
      );
    }
    return env.GOOGLE_API_KEY;
  }

  private isTimeoutError(error: unknown) {
    const err = error as any;
    return (
      err?.name === "AbortError" ||
      err?.code === "UND_ERR_CONNECT_TIMEOUT" ||
      err?.cause?.code === "UND_ERR_CONNECT_TIMEOUT"
    );
  }

  /* ========= CONTEXT ========= */

  private async buildLibraryContext(user: AuthUser): Promise<ContextResult> {
    const courses = await prisma.course.findMany({
      where: {
        OR: [
          { ownerId: user.id },
          { memberships: { some: { userId: user.id } } },
        ],
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, title: true },
    });

    const courseIds = courses.map((c) => c.id);

    const notes = await prisma.note.findMany({
      where: {
        authorId: user.id,
        ...(courseIds.length ? { courseId: { in: courseIds } } : {}),
      },
      take: MAX_NOTES,
      orderBy: { createdAt: "desc" },
      select: { title: true, content: true },
    });

    const files = await prisma.file.findMany({
      where: {
        uploaderId: user.id,
      },
      take: MAX_FILES,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        fileName: true,
        mimeType: true,
        storagePath: true,
      },
    });

    let used = 0;
    const chunks: string[] = [];

    const append = (text: string) => {
      if (!text) return;
      const remaining = MAX_CONTEXT_CHARS - used;
      if (remaining <= 0) return;
      const slice = text.slice(0, remaining);
      chunks.push(slice);
      used += slice.length;
    };

    append(courses.map((c) => `COURSE: ${c.title}`).join("\n") + "\n\n");

    const noteItems = notes.filter((n) => n.content?.trim());
    const noteCount = noteItems.length;

    for (const n of noteItems) {
      append(`NOTE: ${n.title}
${this.truncate(n.content)}

`);
    }

    let fileCount = 0;

    for (const f of files) {
      const text = await this.extractFileText(f);
      if (text) {
        fileCount += 1;
        append(`FILE: ${f.fileName}
${this.truncate(text)}

`);
      }
    }

    const content = chunks.join("").trim();
    return { content: content || undefined, noteCount, fileCount };
  }

  private async runForCourse(
    user: AuthUser,
    courseId: string,
    action: AiAction,
    buildPrompt: (content: string) => string
  ): Promise<AiOutput> {
    const { content, noteCount, fileCount } = await this.buildCourseContext(
      user,
      courseId
    );

    this.logRequest(user.id, action, {
      scope: "course",
      courseId,
      noteCount,
      fileCount,
    });

    const output = content
      ? await this.generateWithGemini(buildPrompt(content))
      : this.emptyMessage();

    this.logResponse(user.id, action, output);
    return { output, source: "course", courseId };
  }

  private async buildCourseContext(
    user: AuthUser,
    courseId: string
  ): Promise<ContextResult> {
    const normalizedId = courseId?.trim();
    if (!normalizedId) {
      return { content: undefined, noteCount: 0, fileCount: 0 };
    }

    const course = await courseService.ensureAccess(normalizedId, user.id);
    const canViewAll =
      user.role === "ADMIN" || course.ownerId === user.id;

    const notes = await prisma.note.findMany({
      where: {
        courseId: normalizedId,
        authorId: user.id,
      },
      take: MAX_NOTES,
      orderBy: { createdAt: "desc" },
      select: { title: true, content: true },
    });

    const files = await prisma.file.findMany({
      where: {
        courseId: normalizedId,
        ...(canViewAll
          ? {}
          : {
              OR: [{ isPrivate: false }, { uploaderId: user.id }],
            }),
      },
      take: MAX_FILES,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        fileName: true,
        mimeType: true,
        storagePath: true,
      },
    });

    let used = 0;
    const chunks: string[] = [];

    const append = (text: string) => {
      if (!text) return;
      const remaining = MAX_CONTEXT_CHARS - used;
      if (remaining <= 0) return;
      const slice = text.slice(0, remaining);
      chunks.push(slice);
      used += slice.length;
    };

    append(`COURSE: ${course.title}

`);

    const noteItems = notes.filter((n) => n.content?.trim());
    const noteCount = noteItems.length;

    for (const n of noteItems) {
      append(`NOTE: ${n.title}
${this.truncate(n.content)}

`);
    }

    let fileCount = 0;

    for (const f of files) {
      const text = await this.extractFileText(f);
      if (text) {
        fileCount += 1;
        append(`FILE: ${f.fileName}
${this.truncate(text)}

`);
      }
    }

    const content = chunks.join("").trim();
    return {
      content: content || undefined,
      noteCount,
      fileCount,
      courseTitle: course.title,
    };
  }

  private async runForFile(
    user: AuthUser,
    fileId: string,
    action: AiAction,
    buildPrompt: (content: string) => string
  ): Promise<AiOutput> {
    const content = await this.buildFileContext(user, fileId);
    const fileCount = content ? 1 : 0;

    this.logRequest(user.id, action, {
      scope: "file",
      fileId,
      fileCount,
    });

    const output = content
      ? await this.generateWithGemini(buildPrompt(content))
      : this.emptyMessage();

    this.logResponse(user.id, action, output);
    return { output, source: "file", fileId };
  }

  private async buildFileContext(user: AuthUser, fileId: string) {
    const file = await this.getFileForUser(user, fileId);
    const text = await this.extractFileText(file);
    return text?.trim() || undefined;
  }

  private async buildQuizOutput(
    content: string | undefined,
    meta: { source: "file" | "library" | "course"; courseId?: string; fileId?: string }
  ): Promise<AiOutput> {
    if (!content) {
      return {
        output: this.emptyMessage(),
        source: meta.source,
        courseId: meta.courseId,
        fileId: meta.fileId,
      };
    }

    const rawQuiz = await this.generateWithGemini(this.quizPrompt(content));
    const sanitizedQuiz = this.sanitizeQuizOutput(rawQuiz);
    const output = sanitizedQuiz || "AI response was empty.";

    let quizId: string | undefined;

    if (sanitizedQuiz) {
      try {
        const answerKeyRaw = await this.generateWithGemini(
          this.quizAnswerKeyPrompt(content, sanitizedQuiz)
        );
        const answers = this.parseQuizAnswerKey(answerKeyRaw);
        if (answers.length) {
          quizId = this.storeQuizRecord({
            id: randomUUID(),
            source: meta.source,
            courseId: meta.courseId,
            fileId: meta.fileId,
            createdAt: Date.now(),
            questionsText: sanitizedQuiz,
            answers,
          });
        }
      } catch (error) {
        console.warn("[AI] quiz answer key generation failed", {
          name: (error as any)?.name,
          code: (error as any)?.code,
        });
      }
    }

    return {
      output,
      source: meta.source,
      courseId: meta.courseId,
      fileId: meta.fileId,
      quizId,
    };
  }

  private async getFileForUser(user: AuthUser, fileId: string) {
    const normalizedId = fileId?.trim();
    if (!normalizedId) {
      throw new NotFoundError("File not found");
    }

    const file = await prisma.file.findFirst({
      where: { id: normalizedId, uploaderId: user.id },
      select: {
        id: true,
        fileName: true,
        mimeType: true,
        storagePath: true,
      },
    });

    if (!file) {
      throw new NotFoundError("File not found");
    }

    return file;
  }

  /* ========= FILE IO ========= */

  private async extractFileText(file: FileForText) {
    const filePath = path.resolve(this.uploadDir, file.storagePath);

    try {
      if (file.mimeType === "application/pdf") {
        const buffer = await fs.readFile(filePath);
        const parsed = await pdfParse(buffer);
        return parsed.text?.trim();
      }

      if (file.mimeType?.startsWith("text/")) {
        return (await fs.readFile(filePath, "utf-8")).trim();
      }
    } catch {
      return undefined;
    }

    return undefined;
  }

  /* ========= PROMPTS ========= */

  private summaryPrompt(content: string) {
    return `Summarize the following study materials clearly and concisely. Use only the provided materials and do not add external information:

${content}`;
  }

  private notesPrompt(content: string) {
    return `Create structured study notes with headings and bullet points. Use only the provided materials and do not add external information:

${content}`;
  }

  private quizPrompt(content: string) {
    return `Create 10 multiple-choice questions (A-D) using only the provided materials and no external information.
Return ONLY the questions and answer options. Do NOT include correct answers, hints, or explanations.
Number each question clearly (1-10).

${content}`;
  }

  private quizAnswerKeyPrompt(content: string, quizText: string) {
    return `You are generating the answer key for a quiz using ONLY the course materials below.
Return ONLY valid JSON in this exact format:
{"answers":[{"index":1,"correctOption":"A","explanation":"short explanation grounded in the materials"}]}
If the materials do not support a question, set correctOption to "UNKNOWN" and explain why.
Do NOT add markdown or extra text.

COURSE MATERIALS:
${content}

QUIZ:
${quizText}`;
  }

  private chatPrompt(content: string, message: string) {
    return `You are a course-scoped exam assistant. Use only the course materials below to answer the student's question.
You may paraphrase, simplify, and provide illustrative examples that are logically derived from the materials.
Do not introduce new topics or facts outside the materials.
If the question is loosely related, explain the closest relevant concepts from the materials and clarify the limits.
If the question is unrelated to the materials, respond exactly with:
"${OUT_OF_SCOPE_MESSAGE}"
Start responses with: "Based on the uploaded course materials..."

COURSE MATERIALS:
${content}

STUDENT QUESTION:
${message}`;
  }

  private quizCheckPrompt(
    content: string,
    quizText: string,
    answersText: string
  ) {
    return `You are checking a student's answers to a quiz. Use ONLY the course materials below.
Do NOT regenerate the quiz. Evaluate each answer based on the materials.
If the materials do not contain enough information to evaluate, respond exactly with:
"${OUT_OF_SCOPE_MESSAGE}"

COURSE MATERIALS:
${content}

QUIZ:
${quizText}

STUDENT ANSWERS:
${answersText}

Return a concise report listing each question number, Correct/Incorrect, and a short explanation derived from the materials.`;
  }

  /* ========= UTILS ========= */

  private truncate(text: string, max = MAX_ITEM_CHARS) {
    return text.length > max ? text.slice(0, max) + "\n...[truncated]" : text;
  }

  private emptyMessage() {
    return "No study content found. Upload files or add notes first.";
  }

  private logRequest(
    userId: string,
    action: AiAction,
    details: {
      scope: "file" | "course" | "library";
      courseId?: string;
      fileId?: string;
      noteCount?: number;
      fileCount?: number;
    }
  ) {
    const parts = [`action=${action}`, `user=${userId}`, `scope=${details.scope}`];
    if (details.courseId) parts.push(`course=${details.courseId}`);
    if (details.fileId) parts.push(`file=${details.fileId}`);
    if (typeof details.noteCount === "number") parts.push(`notes=${details.noteCount}`);
    if (typeof details.fileCount === "number") parts.push(`files=${details.fileCount}`);
    console.info(`[AI] request ${parts.join(" ")}`);
  }

  private logResponse(userId: string, action: AiAction, output: string) {
    console.info(
      `[AI] response action=${action} user=${userId} length=${output.length}`
    );
  }

  private sanitizeQuizOutput(raw: string) {
    if (!raw) return "";
    const stripped = raw.replace(
      /\s*\(?(?:correct\s*answer|answer)\s*[:\-]\s*[A-Za-z]\)?/gi,
      ""
    );
    const lines = stripped.split(/\r?\n/);
    const filtered = lines.filter(
      (line) =>
        !/^\s*(?:correct\s*answer|answer|answer key)\b/i.test(line)
    );
    return filtered.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  private parseQuizAnswerKey(raw: string): QuizAnswer[] {
    if (!raw) return [];
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) return [];

    try {
      const parsed = JSON.parse(raw.slice(start, end + 1)) as {
        answers?: Array<{
          index?: number;
          correctOption?: string;
          explanation?: string;
        }>;
      };

      if (!Array.isArray(parsed.answers)) return [];

      return parsed.answers
        .map((item) => {
          const index = Number(item.index);
          if (!Number.isFinite(index) || index <= 0) return null;
          const option = typeof item.correctOption === "string"
            ? item.correctOption.trim().toUpperCase()
            : "";
          if (!option) return null;
          if (option !== "UNKNOWN" && !/^[A-Z]$/.test(option)) return null;
          const explanation = typeof item.explanation === "string"
            ? item.explanation.trim()
            : undefined;
          return { index, correctOption: option, explanation };
        })
        .filter((item): item is QuizAnswer => Boolean(item));
    } catch {
      return [];
    }
  }

  private storeQuizRecord(record: QuizRecord): string {
    this.pruneQuizStore();
    this.quizStore.set(record.id, record);
    return record.id;
  }

  private getQuizRecord(quizId: string): QuizRecord | undefined {
    this.pruneQuizStore();
    return this.quizStore.get(quizId);
  }

  private pruneQuizStore() {
    const now = Date.now();
    for (const [id, record] of this.quizStore.entries()) {
      if (now - record.createdAt > QUIZ_TTL_MS) {
        this.quizStore.delete(id);
      }
    }
  }

  private evaluateQuizRecord(record: QuizRecord, answersText: string): string {
    if (!record.answers.length) {
      return "Quiz answer key unavailable. Generate a new quiz to check answers.";
    }

    const provided = this.parseUserAnswers(answersText);
    if (!provided.size) {
      return "No answers detected. Provide answers like 1:A, 2:C.";
    }

    const lines = record.answers
      .sort((a, b) => a.index - b.index)
      .map((answer) => {
        const userAnswer = provided.get(answer.index);
        if (!userAnswer) {
          return `${answer.index}. No answer provided.`;
        }
        if (answer.correctOption === "UNKNOWN") {
          return `${answer.index}. Unable to verify from the materials.`;
        }
        const normalized = userAnswer.toUpperCase();
        const isCorrect = normalized === answer.correctOption;
        const explanation = answer.explanation ? ` ${answer.explanation}` : "";
        if (isCorrect) {
          return `${answer.index}. Correct.${explanation}`;
        }
        return `${answer.index}. Incorrect. Correct answer: ${answer.correctOption}.${explanation}`;
      });

    return lines.join("\n");
  }

  private parseUserAnswers(raw: string): Map<number, string> {
    const result = new Map<number, string>();
    if (!raw) return result;

    const regex = /(\d+)\s*[:\)\-]\s*([A-Za-z])/g;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(raw)) !== null) {
      const index = Number(match[1]);
      const option = match[2]?.trim().toUpperCase();
      if (Number.isFinite(index) && option) {
        result.set(index, option);
      }
    }

    if (result.size) return result;

    const trimmed = raw.trim();
    if (!trimmed) return result;

    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        parsed.forEach((item) => {
          const index = Number(item?.index ?? item?.question);
          const option = typeof item?.answer === "string" ? item.answer.trim().toUpperCase() : "";
          if (Number.isFinite(index) && option) {
            result.set(index, option);
          }
        });
      } else if (parsed && typeof parsed === "object") {
        Object.entries(parsed).forEach(([key, value]) => {
          const index = Number(key);
          const option = typeof value === "string" ? value.trim().toUpperCase() : "";
          if (Number.isFinite(index) && option) {
            result.set(index, option);
          }
        });
      }
    } catch {
      return result;
    }

    return result;
  }
}
