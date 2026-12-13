# Firdavs AI Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Strict Ownership**: Every document in `conversations`, `creations`, `searches`, `codingFiles`, `providerSettings`, and `usageEvents` must have `ownerId == request.auth.uid` and `request.auth.token.email_verified == true`.
2. **Master Gate on Subcollections**: A message in `/conversations/{conversationId}/messages/{messageId}` can only be read or written if the parent conversation document exists and its `ownerId == request.auth.uid`.
3. **PII Isolation**: User email and plan live strictly under `/users/{userId}/private/info`, accessible only when `request.auth.uid == userId`.
4. **Immutable Ownership & Creation Timestamps**: `ownerId`, `uid`, and `createdAt` cannot be modified after creation. `createdAt` must equal `request.time` on creation and `updatedAt` must equal `request.time` on creation and update.
5. **No Shadow Fields**: Every collection enforces exact `hasAll` and `hasOnly` key checks during creation and `affectedKeys().hasOnly(...)` during updates.
6. **Bounded Strings & Lists**: All string fields have explicit `.size()` bounds and all arrays have `.size() <= MAX` bounds.
7. **Secrets Isolation**: API keys are never written to Firestore or returned by any API endpoint; only masked hints (`hasKey`, `keyHint`) and priority settings exist in `providerSettings`.

## 2. The "Dirty Dozen" Adversarial Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated read on `/conversations/c1`**: `auth = null`.
2. **Cross-user read on `/users/otherUid/private/info`**: `auth = { uid: 'attacker', email_verified: true }`.
3. **Unverified email write on `/conversations/c1`**: `auth = { uid: 'u1', email_verified: false }`.
4. **Identity spoofing on create `/conversations/c1`**: `{ ownerId: 'victimUid', ... }` when `auth.uid == 'attacker'`.
5. **Shadow field injection on `/users/u1`**: `{ ..., isAdmin: true }`.
6. **Orphaned message create in `/conversations/nonexistent/messages/m1`**: parent conversation does not exist.
7. **Cross-owner message injection in `/conversations/victimConv/messages/m1`**: parent `ownerId != auth.uid`.
8. **Client-forged `createdAt` timestamp on `/creations/cr1`**: `createdAt: new Date('2020-01-01') != request.time`.
9. **Owner takeover on update `/conversations/c1`**: changing `ownerId` from `'u1'` to `'u2'`.
10. **Blanket list query without owner filter**: `getDocs(collection(db, 'conversations'))` without `where('ownerId', '==', uid)`.
11. **Oversized ID poisoning**: document ID > 128 chars or containing invalid characters (`../etc`).
12. **Terminal status tampering**: updating a `'completed'` creation back to `'pending'` or injecting an invalid enum `'hacked'`.
