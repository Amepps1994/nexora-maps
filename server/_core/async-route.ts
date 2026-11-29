import type { NextFunction, Request, RequestHandler, Response } from "express";

/**
 * V6-QA-01: Express 4 does not catch a rejected promise from an async route handler. The
 * request would hang until the client timed out, and on Node 22 the unhandled rejection stops
 * the whole API process. Every async handler is wrapped so a rejection goes to next(error),
 * where the JSON error handler in app.ts answers 500 without a stack trace.
 */
export function asyncRoute(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}
