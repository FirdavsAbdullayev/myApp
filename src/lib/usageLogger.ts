import { addDoc, collection, serverTimestamp } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase.ts';
import type { Capability } from '../shared/catalog.ts';

export async function logUsageEvent(params: {
  capability: Capability;
  provider: string;
  model: string;
  status: 'success' | 'error' | 'fallback';
  tokensInput?: number;
  tokensOutput?: number;
  latencyMs?: number;
  estimatedCostUsd?: number;
  errorCode?: string;
}): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !auth.currentUser?.emailVerified) return;

  try {
    await addDoc(collection(db, 'usageEvents'), {
      ownerId: uid,
      capability: params.capability,
      provider: params.provider.slice(0, 80),
      model: params.model.slice(0, 120),
      status: params.status,
      tokensInput: Math.max(0, Math.round(params.tokensInput ?? 0)),
      tokensOutput: Math.max(0, Math.round(params.tokensOutput ?? 0)),
      latencyMs: Math.max(0, Math.round(params.latencyMs ?? 0)),
      estimatedCostUsd: Number((params.estimatedCostUsd ?? 0).toFixed(5)),
      ...(params.errorCode ? { errorCode: params.errorCode.slice(0, 80) } : {}),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'usageEvents');
  }
}
