import { Request, Response } from "express";
import { AuthUser } from "../auth/auth.middleware";
import { AiService } from "./ai.service";
import { HttpError } from "../../utils/httpErrors";

const service = new AiService();

const parseFileId = (input: unknown): string | undefined => {
  if (!input) return undefined;

  if (Array.isArray(input)) {
    const ids = input
      .filter((item): item is string => typeof item === "string")
      .map((id) => id.trim())
      .filter(Boolean);
    return ids.length ? ids[0] : undefined;
  }

  if (typeof input === "string") {
    const ids = input
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    return ids.length ? ids[0] : undefined;
  }

  return undefined;
};

const parseCourseId = (input: unknown): string | undefined => {
  if (!input) return undefined;

  if (Array.isArray(input)) {
    const ids = input
      .filter((item): item is string => typeof item === "string")
      .map((id) => id.trim())
      .filter(Boolean);
    return ids.length ? ids[0] : undefined;
  }

  if (typeof input === "string") {
    const ids = input
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    return ids.length ? ids[0] : undefined;
  }

  return undefined;
};

const normalizeOutput = (output?: string): string => {
  const trimmed = (output ?? "").trim();
  return trimmed || "AI response was empty.";
};

type OutputAlias = "summary" | "notes" | "quiz";

const buildOutputPayload = (output: string, alias?: OutputAlias) => {
  const payload: { output: string; summary?: string; notes?: string; quiz?: string } = { output };
  if (alias) {
    payload[alias] = output;
  }
  return payload;
};

const resolveErrorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  return "AI request failed.";
};

const respondUnauthorized = (res: Response, alias?: OutputAlias): void => {
  res.status(401).json(buildOutputPayload("Unauthorized", alias));
};

const logRequest = (
  action: string,
  userId: string,
  target: { fileId?: string; courseId?: string } = {}
): void => {
  const parts = [`action=${action}`, `user=${userId}`];
  if (target.courseId) parts.push(`course=${target.courseId}`);
  if (target.fileId) parts.push(`file=${target.fileId}`);
  console.info(`[AI] request ${parts.join(" ")}`);
};

const handleError = (
  res: Response,
  error: unknown,
  action: string,
  userId: string,
  target: { fileId?: string; courseId?: string } = {},
  alias?: OutputAlias
): void => {
  const message = resolveErrorMessage(error);
  const status = error instanceof HttpError ? error.status : 500;
  const parts = [`action=${action}`, `user=${userId}`];
  if (target.courseId) parts.push(`course=${target.courseId}`);
  if (target.fileId) parts.push(`file=${target.fileId}`);
  console.error(`[AI] failed ${parts.join(" ")}`, error);
  res.status(status).json(buildOutputPayload(message, alias));
};

export const listFiles = async (req: Request, res: Response): Promise<void> => {
  const user = req.user as AuthUser | undefined;

  if (!user) {
    respondUnauthorized(res);
    return;
  }

  logRequest("list-files", user.id);

  try {
    const files = await service.listFilesForUser(user);
    res.json({ files });
  } catch (error) {
    handleError(res, error, "list-files", user.id);
  }
};

export const summarize = async (req: Request, res: Response): Promise<void> => {
  const user = req.user as AuthUser | undefined;

  if (!user) {
    respondUnauthorized(res, "summary");
    return;
  }

  const fileId = parseFileId(req.body?.fileId ?? req.body?.fileIds ?? req.query?.fileId);
  const courseId = parseCourseId(req.body?.courseId ?? req.query?.courseId);
  logRequest("summarize", user.id, { fileId, courseId });

  try {
    const result = fileId
      ? await service.summarize(user, fileId)
      : courseId
        ? await service.summarizeCourse(user, courseId)
        : await service.summarizeLibrary(user);
    const output = normalizeOutput(result.output);
    res.json({ output, summary: output });
  } catch (error) {
    handleError(res, error, "summarize", user.id, { fileId, courseId }, "summary");
  }
};

export const notes = async (req: Request, res: Response): Promise<void> => {
  const user = req.user as AuthUser | undefined;

  if (!user) {
    respondUnauthorized(res, "notes");
    return;
  }

  const fileId = parseFileId(req.body?.fileId ?? req.query?.fileId ?? req.query?.fileIds);
  const courseId = parseCourseId(req.body?.courseId ?? req.query?.courseId);
  logRequest("notes", user.id, { fileId, courseId });

  try {
    const result = fileId
      ? await service.generateNotes(user, fileId)
      : courseId
        ? await service.generateNotesForCourse(user, courseId)
        : await service.generateNotesFromLibrary(user);
    const output = normalizeOutput(result.output);
    res.json({ output, notes: output });
  } catch (error) {
    handleError(res, error, "notes", user.id, { fileId, courseId }, "notes");
  }
};

export const quiz = async (req: Request, res: Response): Promise<void> => {
  const user = req.user as AuthUser | undefined;

  if (!user) {
    respondUnauthorized(res, "quiz");
    return;
  }

  const fileId = parseFileId(req.body?.fileId ?? req.query?.fileId ?? req.query?.fileIds);
  const courseId = parseCourseId(req.body?.courseId ?? req.query?.courseId);
  logRequest("quiz", user.id, { fileId, courseId });

  try {
  const result = fileId
      ? await service.generateQuiz(user, fileId)
      : courseId
        ? await service.generateQuizForCourse(user, courseId)
        : await service.generateQuizFromLibrary(user);
  const output = normalizeOutput(result.output);
  const payload: { output: string; quiz: string; quizId?: string } = {
    output,
    quiz: output,
  };
  if (result.quizId) {
    payload.quizId = result.quizId;
  }
  res.json(payload);
  } catch (error) {
    handleError(res, error, "quiz", user.id, { fileId, courseId }, "quiz");
  }
};

export const chat = async (req: Request, res: Response): Promise<void> => {
  const user = req.user as AuthUser | undefined;

  if (!user) {
    respondUnauthorized(res);
    return;
  }

  const courseId = parseCourseId(req.body?.courseId ?? req.query?.courseId);
  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  logRequest("chat", user.id, { courseId });

  if (!courseId || !message) {
    res.status(400).json({ output: "courseId and message required" });
    return;
  }

  try {
    const result = await service.chat(user, courseId, message);
    const output = normalizeOutput(result.output);
    res.json({ output });
  } catch (error) {
    handleError(res, error, "chat", user.id, { courseId });
  }
};

export const quizCheck = async (req: Request, res: Response): Promise<void> => {
  const user = req.user as AuthUser | undefined;

  if (!user) {
    respondUnauthorized(res);
    return;
  }

  const courseId = parseCourseId(req.body?.courseId ?? req.query?.courseId);
  const quizText = typeof req.body?.quizText === "string" ? req.body.quizText.trim() : "";
  const quizId = typeof req.body?.quizId === "string" ? req.body.quizId.trim() : "";
  const rawAnswers = req.body?.answers;
  const answers =
    typeof rawAnswers === "string"
      ? rawAnswers.trim()
      : rawAnswers
        ? JSON.stringify(rawAnswers)
        : "";
  logRequest("quiz-check", user.id, { courseId });

  if (!courseId || (!quizText && !quizId) || !answers) {
    res.status(400).json({ output: "courseId, quizText or quizId, and answers required" });
    return;
  }

  try {
    const result = await service.checkQuizAnswers(
      user,
      courseId,
      quizText,
      answers,
      quizId || undefined
    );
    const output = normalizeOutput(result.output);
    res.json({ output, evaluation: output });
  } catch (error) {
    handleError(res, error, "quiz-check", user.id, { courseId });
  }
};
