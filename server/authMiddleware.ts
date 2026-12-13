import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };
import { ensureOwnerUid } from './ecosystemStore.ts';

const adminApp = getApps().length
  ? getApp()
  : initializeApp({
      projectId: firebaseConfig.projectId,
    });

export const adminAuth = getAuth(adminApp);

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
}

export function isOwnerToken(decoded: DecodedIdToken): boolean {
  if (!decoded.email_verified) return false;
  const configuredOwner = process.env.OWNER_EMAIL?.trim().toLowerCase();
  const userEmail = decoded.email?.trim().toLowerCase();
  if (configuredOwner) {
    return userEmail === configuredOwner;
  }
  if (userEmail === 'firdavsabdullayev622@gmail.com') {
    ensureOwnerUid(decoded.uid);
    return true;
  }
  const claimedUid = ensureOwnerUid(decoded.uid);
  return decoded.uid === claimedUid;
}

export async function requireAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Invalid authorization token.' });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.user = decoded;
    next();
  } catch (error) {
    console.error('Firebase token verification error:', error);
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
  }
}

export async function requireOwner(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  await requireAuth(req, res, () => {
    if (!req.user || !isOwnerToken(req.user)) {
      res.status(403).json({
        error: 'Owner authorization required for ecosystem, local gateway, and Telegram bot controls.',
      });
      return;
    }
    next();
  });
}
