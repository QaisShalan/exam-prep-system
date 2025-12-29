import { NextFunction, Request, Response, Router } from "express";
import { chat, listFiles, notes, quiz, quizCheck, summarize } from "./ai.controller";
import { authMiddleware } from "../auth/auth.middleware";

const router = Router();
const handle =
  (handler: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    handler(req, res).catch(next);
  };

// List files available for AI processing
router.get(
  "/files",
  authMiddleware,
  handle(listFiles)
);

router.post(
  "/summarize",
  authMiddleware,
  handle(summarize)
);

router.get(
  "/summarize",
  authMiddleware,
  handle(summarize)
);

router.post(
  "/notes",
  authMiddleware,
  handle(notes)
);
router.get(
  "/notes",
  authMiddleware,
  handle(notes)
);

router.post(
  "/quiz",
  authMiddleware,
  handle(quiz)
);
router.get(
  "/quiz",
  authMiddleware,
  handle(quiz)
);

router.post(
  "/chat",
  authMiddleware,
  handle(chat)
);

router.post(
  "/quiz-check",
  authMiddleware,
  handle(quizCheck)
);

export default router;
