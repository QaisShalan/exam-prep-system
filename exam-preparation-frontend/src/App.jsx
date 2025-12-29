import React, { useState, useEffect } from "react";
import "./App.css";
import studying from "./studying.png";
import {
  API_BASE,
  apiRequest,
  clearAuthSession,
  getAuthToken,
  setAuthSession,
} from "./api";

const AuthPage = ({ onSuccess }) => {
  const [mode, setMode] = useState("login");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async () => {
    setError("");
    const normalizedEmail = email.trim().toLowerCase();

    if (!normalizedEmail.endsWith("@std.neu.edu.tr")) {
      setError("Email must end with @std.neu.edu.tr");
      return;
    }
    if (mode === "signup" && !fullName.trim()) {
      setError("Full name is required");
      return;
    }
    if (password.length < 4) {
      setError("Password must be at least 4 characters");
      return;
    }

    const endpoint = mode === "signup" ? "/api/auth/register" : "/api/auth/login";
    const payload =
      mode === "signup"
        ? { fullName: fullName.trim(), email: normalizedEmail, password }
        : { email: normalizedEmail, password };

    try {
      setIsSubmitting(true);
      const result = await apiRequest(endpoint, {
        method: "POST",
        body: payload,
        auth: false,
      });
      if (!result?.token) {
        throw new Error("Authentication failed");
      }
      setAuthSession(result.token, result.user);
      onSuccess(result.user);
    } catch (err) {
      const status = err?.status ? ` (HTTP ${err.status})` : "";
      const message = err?.message ? `${err.message}${status}` : `Authentication failed${status}`;
      console.error("[Auth] request failed", {
        mode,
        endpoint,
        status: err?.status,
        message: err?.message,
      });
      setError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className={`auth-page light`}>
      <div className="auth-card">
        <h2>{mode === "login" ? "Welcome Back" : "Create Account"}</h2>
        {mode === "signup" && (
          <input
            placeholder="Full Name"
            value={fullName}
            onChange={e => setFullName(e.target.value)}
          />
        )}
        <input
          placeholder="Email"
          value={email}
          onChange={e => setEmail(e.target.value)}
        />
        <input
          type="password"
          placeholder="Password"
          value={password}
          onChange={e => setPassword(e.target.value)}
        />
        {error && <p className="auth-error">{error}</p>}
        <button onClick={handleSubmit} disabled={isSubmitting}>
          {isSubmitting ? "Please wait..." : mode === "login" ? "Login" : "Sign Up"}
        </button>
        <p className="auth-switch">
          {mode === "login" ? "Don't have an account?" : "Already have an account?"}
          <span
            onClick={() => {
              setMode(mode === "login" ? "signup" : "login");
              setError("");
            }}
          >
            {mode === "login" ? " Sign Up" : " Login"}
          </span>
        </p>
      </div>
    </div>
  );
};

const WelcomeAI = ({ onLogout, theme, toggleTheme, goUpload, goProfDux }) => {
  return (
    <div className={`ai-welcome-page ${theme}`}>
      <button className="theme-toggle" onClick={toggleTheme}>
        {theme === "dark" ? "☀ Light Mode" : "🌙 Dark Mode"}
      </button>
      <div className="ai-content">
        <h1>
          Welcome to <span>ProfDux Exam Preparation System</span>
        </h1>
        <p>
          Upload your study materials, generate summaries, create quizzes, and prepare smarter — not harder.
        </p>
        <p className="sub-text">Support your academic journey with the power of ProfDux.</p>
        <div className="ai-buttons">
          <button className="primary-btn" onClick={goUpload}>Upload Materials</button>
          <button className="secondary-btn" onClick={goProfDux}>Ask ProfDux</button>
        </div>
      </div>
      <div className="ai-image">
        <img src={studying} alt="ProfDux studying" />
      </div>
      <button className="logout-btn" onClick={onLogout}>Logout</button>
    </div>
  );
};

const ProfDuxAI = ({ goBack, theme, toggleTheme, onAuthError }) => {
  const [aiOutput, setAiOutput] = useState("Your AI result will appear here...");
  const [targetCourse, setTargetCourse] = useState("all");
  const [courses, setCourses] = useState([]);
  const [files, setFiles] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [chatPending, setChatPending] = useState(false);
  const [lastQuizOutput, setLastQuizOutput] = useState("");
  const [lastQuizId, setLastQuizId] = useState("");
  const [quizAnswers, setQuizAnswers] = useState("");
  const [quizCheckOutput, setQuizCheckOutput] = useState("");
  const [quizCheckPending, setQuizCheckPending] = useState(false);

  const canChat = targetCourse !== "all";
  const canQuizCheck = targetCourse !== "all";

  const handleApiError = (error) => {
    if (error?.status === 401) {
      clearAuthSession();
      onAuthError();
      return;
    }
    setAiOutput(error?.message || "AI request failed.");
  };

  useEffect(() => {
    let mounted = true;

    const loadData = async () => {
      try {
        const [courseRes, fileRes] = await Promise.all([
          apiRequest("/api/courses/joined"),
          apiRequest("/api/ai/files"),
        ]);
        if (!mounted) return;
        setCourses(courseRes.data || []);
        setFiles(fileRes.files || []);
      } catch (error) {
        if (!mounted) return;
        handleApiError(error);
      }
    };

    loadData();
    return () => {
      mounted = false;
    };
  }, []);

  const sanitizeQuizOutput = (text) => {
    if (!text) return "";
    const stripped = text.replace(
      /\s*\(?(?:correct\s*answer|answer)\s*[:\-]\s*[A-Za-z]\)?/gi,
      ""
    );
    return stripped
      .split(/\r?\n/)
      .filter((line) => !/^\s*(?:correct\s*answer|answer|answer key)\b/i.test(line))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  };

  const handleAction = async (action) => {
    const actionMap = {
      Summary: "summarize",
      "Study Notes": "notes",
      Quiz: "quiz",
    };
    const endpoint = actionMap[action] || "summarize";
    const payload = targetCourse !== "all" ? { courseId: targetCourse } : undefined;

    try {
      setAiOutput("ProfDux is thinking...");
      const result = await apiRequest(`/api/ai/${endpoint}`, {
        method: "POST",
        body: payload,
      });
      const rawOutput = result.output || result.summary || result.notes || result.quiz || "AI response was empty.";
      const output = endpoint === "quiz" ? sanitizeQuizOutput(rawOutput) : rawOutput;
      setAiOutput(output);
      if (endpoint === "quiz") {
        setLastQuizOutput(output);
        setLastQuizId(result.quizId || "");
        setQuizCheckOutput("");
      }
    } catch (error) {
      handleApiError(error);
    }
  };

  const handleChatSend = async () => {
    if (!canChat || chatPending) return;
    const message = chatInput.trim();
    if (!message) return;

    setChatMessages((prev) => [...prev, { role: "user", content: message }]);
    setChatInput("");
    setChatPending(true);

    try {
      const result = await apiRequest("/api/ai/chat", {
        method: "POST",
        body: { courseId: targetCourse, message },
      });
      const output = result.output || "AI response was empty.";
      setChatMessages((prev) => [...prev, { role: "assistant", content: output }]);
    } catch (error) {
      console.error("[AI chat] request failed", error);
      const output = error?.message || "AI request failed.";
      setChatMessages((prev) => [...prev, { role: "assistant", content: output }]);
    } finally {
      setChatPending(false);
    }
  };

  const handleQuizCheck = async () => {
    if (!lastQuizOutput.trim()) {
      setQuizCheckOutput("Generate a quiz first to check answers.");
      return;
    }
    if (!canQuizCheck) {
      setQuizCheckOutput("Select a course to check answers.");
      return;
    }
    const answers = quizAnswers.trim();
    if (!answers) {
      setQuizCheckOutput("Enter your answers to check.");
      return;
    }

    setQuizCheckPending(true);
    try {
      const result = await apiRequest("/api/ai/quiz-check", {
        method: "POST",
        body: {
          courseId: targetCourse,
          quizText: lastQuizOutput,
          answers,
          ...(lastQuizId ? { quizId: lastQuizId } : {}),
        },
      });
      const output = result.output || result.evaluation || "AI response was empty.";
      setQuizCheckOutput(output);
    } catch (error) {
      console.error("[AI quiz-check] request failed", error);
      setQuizCheckOutput(error?.message || "Quiz check failed.");
    } finally {
      setQuizCheckPending(false);
    }
  };

  return (
    <div className={`upload-page ${theme}`}>
      <button className="theme-toggle" onClick={toggleTheme}>
        {theme === "dark" ? "☀ Light Mode" : "🌙 Dark Mode"}
      </button>
      <button className="back-btn" onClick={goBack}>← Back</button>

      <div className="upload-card">
        <h2 style={{ fontSize: "28px", fontWeight: "bold" }}></h2>
        <hr style={{ margin: "20px 0", opacity: "0.2" }} />

        <div className="ai-assistant-header" style={{ marginBottom: "20px" }}>
          <h3 style={{ display: "flex", alignItems: "center", gap: "10px", fontSize: "22px" }}>
            <span role="img" aria-label="bot"></span> ProfDux Assistant
          </h3>
          <p style={{ color: "gray", fontSize: "14px" }}>
            Choose a course to focus on:
          </p>

          <select
            value={targetCourse}
            onChange={(e) => setTargetCourse(e.target.value)}
            style={{ marginTop: "10px", padding: "8px", borderRadius: "5px", width: "100%", maxWidth: "300px" }}
          >
            <option value="all">(All Courses)</option>
            {courses.map(c => (
              <option key={c.id} value={c.id}>
                {c.title}{c.code ? ` (${c.code})` : ""}
              </option>
            ))}
          </select>
        </div>

        <div className="ai-action-buttons" style={{ display: "flex", gap: "10px", marginBottom: "30px", flexWrap: "wrap" }}>
          <button
            className="secondary-btn"
            style={{ fontSize: "14px", padding: "10px 20px" }}
            onClick={() => handleAction("Summary")}
          >
            AI: Summarize notes
          </button>
          <button
            className="secondary-btn"
            style={{ fontSize: "14px", padding: "10px 20px" }}
            onClick={() => handleAction("Study Notes")}
          >
            AI: Create Study Notes
          </button>
          <button
            className="secondary-btn"
            style={{ fontSize: "14px", padding: "10px 20px" }}
            onClick={() => handleAction("Quiz")}
          >
            AI: Generate Quiz
          </button>
        </div>

        <div style={{ marginBottom: "24px" }}>
          <h3 style={{ fontSize: "20px", marginBottom: "10px" }}>Course Chat</h3>
          {!canChat && (
            <p style={{ color: "gray", fontSize: "13px", marginBottom: "10px" }}>
              Select a course to enable chat.
            </p>
          )}
          <div
            style={{
              background: theme === "dark" ? "#0f172a" : "#ffffff",
              border: "1px solid var(--border)",
              borderRadius: "12px",
              padding: "12px",
              minHeight: "140px",
              maxHeight: "240px",
              overflowY: "auto",
            }}
          >
            {chatMessages.length === 0 ? (
              <p style={{ color: "gray", fontSize: "13px" }}>No messages yet.</p>
            ) : (
              chatMessages.map((msg, idx) => (
                <div
                  key={`${msg.role}-${idx}`}
                  style={{
                    display: "flex",
                    justifyContent: msg.role === "user" ? "flex-end" : "flex-start",
                    marginBottom: "8px",
                  }}
                >
                  <div
                    style={{
                      maxWidth: "75%",
                      padding: "8px 12px",
                      borderRadius: "10px",
                      background: msg.role === "user"
                        ? "var(--accent)"
                        : theme === "dark"
                          ? "#1f2937"
                          : "#f1f5f9",
                      color: msg.role === "user" ? "#ffffff" : "var(--text-main)",
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {msg.content}
                  </div>
                </div>
              ))
            )}
          </div>
          <div style={{ display: "flex", gap: "10px", marginTop: "10px" }}>
            <input
              type="text"
              placeholder={canChat ? "Ask a question about this course..." : "Select a course to chat"}
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              disabled={!canChat || chatPending}
              style={{
                flex: 1,
                padding: "10px",
                borderRadius: "8px",
                border: "1px solid var(--border)",
                background: "var(--input-bg)",
                color: "var(--text-main)",
              }}
            />
            <button
              className="secondary-btn"
              style={{ fontSize: "14px", padding: "10px 20px" }}
              onClick={handleChatSend}
              disabled={!canChat || chatPending || !chatInput.trim()}
            >
              {chatPending ? "Sending..." : "Send"}
            </button>
          </div>
        </div>

        <h3 style={{ fontSize: "20px", marginBottom: "15px" }}>AI Output</h3>
        <div
          className="ai-output-box"
          style={{
            background: theme === "dark" ? "#1a1a1a" : "#f9f9f9",
            border: "1px solid #444",
            borderRadius: "12px",
            padding: "20px",
            minHeight: "200px",
            color: theme === "dark" ? "#fff" : "#000",
            fontSize: "15px",
            lineHeight: "1.6",
            whiteSpace: "pre-wrap",
          }}
        >
          {aiOutput}
        </div>

        {lastQuizOutput && (
          <div style={{ marginTop: "24px" }}>
            <h3 style={{ fontSize: "20px", marginBottom: "10px" }}>Quiz Answer Check</h3>
            <p style={{ color: "gray", fontSize: "13px", marginBottom: "10px" }}>
              Enter your answers (e.g., 1:A, 2:C, 3:B).
            </p>
            <textarea
              value={quizAnswers}
              onChange={(e) => setQuizAnswers(e.target.value)}
              disabled={!canQuizCheck || quizCheckPending}
              style={{
                width: "100%",
                minHeight: "90px",
                padding: "10px",
                borderRadius: "8px",
                border: "1px solid var(--border)",
                background: "var(--input-bg)",
                color: "var(--text-main)",
                marginBottom: "10px",
              }}
            />
            <button
              className="secondary-btn"
              style={{ fontSize: "14px", padding: "10px 20px" }}
              onClick={handleQuizCheck}
              disabled={!canQuizCheck || quizCheckPending}
            >
              {quizCheckPending ? "Checking..." : "Check Answers"}
            </button>
            {quizCheckOutput && (
              <div
                className="ai-output-box"
                style={{
                  marginTop: "12px",
                  background: theme === "dark" ? "#1a1a1a" : "#f9f9f9",
                  border: "1px solid #444",
                  borderRadius: "12px",
                  padding: "16px",
                  color: theme === "dark" ? "#fff" : "#000",
                  fontSize: "14px",
                  lineHeight: "1.6",
                  whiteSpace: "pre-wrap",
                }}
              >
                {quizCheckOutput}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

const UploadMaterials = ({ goBack, theme, toggleTheme, onAuthError }) => {
  const [courses, setCourses] = useState([]);
  const [notes, setNotes] = useState([]);
  const [files, setFiles] = useState([]);
  const [exams, setExams] = useState([]);

  const [activeCourseId, setActiveCourseId] = useState("all");

  const [courseTitle, setCourseTitle] = useState("");
  const [courseCode, setCourseCode] = useState("");
  const [noteTitle, setNoteTitle] = useState("");
  const [noteContent, setNoteContent] = useState("");
  const [examTitle, setExamTitle] = useState("");
  const [examDate, setExamDate] = useState("");
  const [examDescription, setExamDescription] = useState("");

  const handleApiError = (error) => {
    if (error?.status === 401) {
      clearAuthSession();
      onAuthError();
      return;
    }
    alert(error?.message || "Request failed");
  };

  const loadCourses = async () => {
    try {
      const result = await apiRequest("/api/courses/joined");
      setCourses(result.data || []);
    } catch (error) {
      handleApiError(error);
    }
  };

  const loadCourseData = async (courseIds) => {
    if (!courseIds.length) {
      setNotes([]);
      setFiles([]);
      setExams([]);
      return;
    }

    try {
      const [noteGroups, fileGroups, examGroups] = await Promise.all([
        Promise.all(courseIds.map(id => apiRequest(`/api/notes?courseId=${encodeURIComponent(id)}`))),
        Promise.all(courseIds.map(id => apiRequest(`/api/files?courseId=${encodeURIComponent(id)}`))),
        Promise.all(courseIds.map(id => apiRequest(`/courses/${encodeURIComponent(id)}/exams`))),
      ]);

      setNotes(noteGroups.flatMap(group => group.data || []));
      setFiles(fileGroups.flatMap(group => group.data || []));
      setExams(examGroups.flatMap(group => group.data || []));
    } catch (error) {
      handleApiError(error);
    }
  };

  useEffect(() => {
    loadCourses();
  }, []);

  useEffect(() => {
    if (!courses.length) {
      setNotes([]);
      setFiles([]);
      setExams([]);
      return;
    }

    const courseIds = activeCourseId === "all"
      ? courses.map(course => course.id)
      : [activeCourseId];

    loadCourseData(courseIds);
  }, [activeCourseId, courses]);

  const createCourse = async () => {
    if (!courseTitle.trim()) return;

    try {
      const result = await apiRequest("/api/courses", {
        method: "POST",
        body: { title: courseTitle.trim(), code: courseCode.trim() || undefined },
      });

      setCourses(prev => [result.data, ...prev]);
      setCourseTitle("");
      setCourseCode("");
    } catch (error) {
      handleApiError(error);
    }
  };

  const createNote = async () => {
    if (!noteTitle.trim() || !noteContent.trim() || activeCourseId === "all") {
      alert("Please select a specific course first to add a note.");
      return;
    }

    try {
      const result = await apiRequest("/api/notes", {
        method: "POST",
        body: {
          courseId: activeCourseId,
          title: noteTitle.trim(),
          content: noteContent.trim(),
          isPrivate: true,
        },
      });
      setNotes(prev => [result.data, ...prev]);
      setNoteTitle("");
      setNoteContent("");
    } catch (error) {
      handleApiError(error);
    }
  };

  const handleFileUpload = async (e) => {
    if (activeCourseId === "all") {
      alert("Please select a specific course before uploading files.");
      return;
    }
    const file = e.target.files[0];
    if (!file) return;

    const formData = new FormData();
    formData.append("file", file);
    formData.append("courseId", activeCourseId);
    formData.append("isPrivate", "true");

    try {
      const result = await apiRequest("/api/files/upload", {
        method: "POST",
        body: formData,
        isFormData: true,
      });
      setFiles(prev => [result.data, ...prev]);
      e.target.value = "";
    } catch (error) {
      handleApiError(error);
    }
  };

  const addExam = async () => {
    if (!examTitle.trim() || !examDate || activeCourseId === "all") {
      alert("Please select a course and enter exam details.");
      return;
    }

    try {
      const description = examDescription.trim();
      const result = await apiRequest(`/courses/${activeCourseId}/exams`, {
        method: "POST",
        body: {
          title: examTitle.trim(),
          date: examDate,
          ...(description ? { description } : {}),
        },
      });
      setExams(prev => [...prev, result.data]);
      setExamTitle("");
      setExamDate("");
      setExamDescription("");
    } catch (error) {
      handleApiError(error);
    }
  };

  const deleteNote = async (id) => {
    try {
      await apiRequest(`/api/notes/${id}`, { method: "DELETE" });
      setNotes(prev => prev.filter(note => note.id !== id));
    } catch (error) {
      handleApiError(error);
    }
  };

  const deleteFile = async (id) => {
    try {
      await apiRequest(`/api/files/${id}`, { method: "DELETE" });
      setFiles(prev => prev.filter(file => file.id !== id));
    } catch (error) {
      handleApiError(error);
    }
  };

  const deleteExam = async (id) => {
    try {
      await apiRequest(`/exams/${id}`, { method: "DELETE" });
      setExams(prev => prev.filter(exam => exam.id !== id));
    } catch (error) {
      handleApiError(error);
    }
  };

  const downloadNote = (note) => {
    const element = document.createElement("a");
    const file = new Blob([note.content], { type: "text/plain" });
    element.href = URL.createObjectURL(file);
    element.download = `${note.title}.txt`;
    document.body.appendChild(element);
    element.click();
    element.remove();
  };

  const downloadFile = async (file) => {
    try {
      const token = getAuthToken();
      if (!token) {
        clearAuthSession();
        onAuthError();
        return;
      }
      const response = await fetch(`${API_BASE}/api/files/${file.id}/download`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!response.ok) {
        const text = await response.text();
        let message = `Download failed (${response.status})`;
        if (text) {
          try {
            const data = JSON.parse(text);
            message = data.message || message;
          } catch {
            message = text;
          }
        }
        throw new Error(message);
      }

      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = file.fileName || file.name || "download";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectUrl);
    } catch (error) {
      handleApiError(error);
    }
  };

  const formatExamDate = (value) => {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return date.toISOString().slice(0, 10);
  };

  const filteredNotes = activeCourseId === "all"
    ? notes
    : notes.filter(n => n.courseId === activeCourseId);
  const filteredFiles = activeCourseId === "all"
    ? files
    : files.filter(f => f.courseId === activeCourseId);
  const filteredExams = activeCourseId === "all"
    ? exams
    : exams.filter(ex => ex.courseId === activeCourseId);

  return (
    <div className={`upload-page ${theme}`}>
      <button className="theme-toggle" onClick={toggleTheme}>
        {theme === "dark" ? "☀ Light Mode" : "🌙 Dark Mode"}
      </button>

      <button className="back-btn" onClick={goBack}>← Back</button>

      <div className="upload-card">
        <h2>Academic Workspace</h2>

        <div className="section">
          <h3>1. Manage & Select Course</h3>
          <div className="course-management">
            <input
              placeholder="New Course Title"
              value={courseTitle}
              onChange={e => setCourseTitle(e.target.value)}
            />
            <input
              placeholder="Code"
              value={courseCode}
              onChange={e => setCourseCode(e.target.value)}
            />
            <button className="upload-btn green" onClick={createCourse}>Add New Course</button>
          </div>

          <div className="course-selector-box">
            <label>Working on Course:</label>
            <select value={activeCourseId} onChange={(e) => setActiveCourseId(e.target.value)}>
              <option value="all">View All Courses</option>
              {courses.map(c => (
                <option key={c.id} value={c.id}>
                  {c.title}{c.code ? ` (${c.code})` : ""}
                </option>
              ))}
            </select>
          </div>
        </div>

        <hr />

        <div className="section">
          <h3>Notes for {activeCourseId === "all" ? "All Courses" : courses.find(c => c.id === activeCourseId)?.title}</h3>
          {activeCourseId !== "all" && (
            <>
              <input
                placeholder="Note Title"
                value={noteTitle}
                onChange={e => setNoteTitle(e.target.value)}
              />
              <textarea
                placeholder="Type your notes here..."
                value={noteContent}
                onChange={e => setNoteContent(e.target.value)}
              />
              <button className="upload-btn green" onClick={createNote}>Save Note to Course</button>
            </>
          )}

          <div className="list-view">
            {filteredNotes.map(n => (
              <div key={n.id} className="item-row">
                <span> {n.title}</span>
                <div className="actions">
                  <button onClick={() => downloadNote(n)} title="Download Note">📥</button>
                  <button className="del" onClick={() => deleteNote(n.id)} title="Delete Note">🗑️</button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <hr />

        <div className="section">
          <h3>Materials {activeCourseId === "all" ? "All Courses" : courses.find(c => c.id === activeCourseId)?.title}</h3>
          {activeCourseId !== "all" && <input type="file" onChange={handleFileUpload} />}
          <div className="list-view">
            {filteredFiles.map(f => (
              <div key={f.id} className="item-row">
                <span>📄 {f.fileName || f.name}</span>
                <div className="actions">
                  <button className="view-link" onClick={() => downloadFile(f)} title="Download/View File">Download</button>
                  <button className="del" onClick={() => deleteFile(f.id)} title="Delete File">🗑️</button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <hr />

        <div className="section">
          <h3> Exam Scheduler</h3>
          {activeCourseId !== "all" && (
            <div className="exam-inputs">
              <input
                placeholder="Exam Name / Code"
                value={examTitle}
                onChange={e => setExamTitle(e.target.value)}
              />
              <input
                type="date"
                value={examDate}
                onChange={e => setExamDate(e.target.value)}
              />
              <input
                placeholder="Description (optional)"
                value={examDescription}
                onChange={e => setExamDescription(e.target.value)}
              />
              <button className="upload-btn green" onClick={addExam}>Schedule Exam</button>
            </div>
          )}

          <table className="exam-table">
            <thead>
              <tr>
                <th>Exam</th>
                <th>Date</th>
                <th>Description</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {filteredExams.length === 0 ? (
                <tr><td colSpan="4" className="exam-empty">No exams scheduled for this view</td></tr>
              ) : (
                filteredExams.map(ex => (
                  <tr key={ex.id}>
                    <td>{ex.title}</td>
                    <td>{formatExamDate(ex.date)}</td>
                    <td>{ex.description || "-"}</td>
                    <td>
                      <button className="del" onClick={() => deleteExam(ex.id)} title="Delete Exam">🗑️</button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export default function App() {
  const [isAuthenticated, setIsAuthenticated] = useState(!!getAuthToken());
  const [theme, setTheme] = useState("dark");
  const [page, setPage] = useState("welcome");

  const toggleTheme = () => setTheme(prev => (prev === "dark" ? "light" : "dark"));

  const handleLogout = () => {
    clearAuthSession();
    setIsAuthenticated(false);
    setPage("welcome");
  };

  return (
    <div className={`app ${theme}`}>
      {!isAuthenticated ? (
        <AuthPage onSuccess={() => setIsAuthenticated(true)} />
      ) : page === "upload" ? (
        <UploadMaterials
          theme={theme}
          toggleTheme={toggleTheme}
          goBack={() => setPage("welcome")}
          onAuthError={handleLogout}
        />
      ) : page === "profdux" ? (
        <ProfDuxAI
          theme={theme}
          toggleTheme={toggleTheme}
          goBack={() => setPage("welcome")}
          onAuthError={handleLogout}
        />
      ) : (
        <WelcomeAI
          theme={theme}
          toggleTheme={toggleTheme}
          goUpload={() => setPage("upload")}
          goProfDux={() => setPage("profdux")}
          onLogout={handleLogout}
        />
      )}
    </div>
  );
}
