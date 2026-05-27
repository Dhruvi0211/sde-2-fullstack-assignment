import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';

export interface AuthedRequest extends Request {
  userId?: number;
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'missing_token' });
  }
  const token = header.slice('Bearer '.length);
  try {
    const payload = jwt.verify(token, env.jwtSecret) as jwt.JwtPayload;
    if (!payload || (typeof payload.sub !== 'string' && typeof payload.sub !== 'number')) {
      throw new Error('invalid_token');
    }
    req.userId = Number(payload.sub);
    return next();
  } catch {
    return res.status(401).json({ error: 'invalid_token' });
  }
}
