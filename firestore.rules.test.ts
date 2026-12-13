/**
 * Firestore Security Rules Test Spec (Dirty Dozen Adversarial Suite)
 * Run with @firebase/rules-unit-testing against Firebase Emulator Suite.
 */
export const DIRTY_DOZEN_CASES = [
  { name: '1. Unauthenticated read on conversation', expected: 'PERMISSION_DENIED' },
  { name: '2. Cross-user read on private PII', expected: 'PERMISSION_DENIED' },
  { name: '3. Unverified email write on conversation', expected: 'PERMISSION_DENIED' },
  { name: '4. Identity spoofing on conversation create', expected: 'PERMISSION_DENIED' },
  { name: '5. Shadow field injection on user profile', expected: 'PERMISSION_DENIED' },
  { name: '6. Orphaned message create without parent conversation', expected: 'PERMISSION_DENIED' },
  { name: '7. Cross-owner message injection', expected: 'PERMISSION_DENIED' },
  { name: '8. Client-forged createdAt timestamp', expected: 'PERMISSION_DENIED' },
  { name: '9. Owner takeover on conversation update', expected: 'PERMISSION_DENIED' },
  { name: '10. Unscoped blanket list query', expected: 'PERMISSION_DENIED' },
  { name: '11. Oversized or traversal document ID poisoning', expected: 'PERMISSION_DENIED' },
  { name: '12. Terminal status tampering on completed creation', expected: 'PERMISSION_DENIED' },
];
