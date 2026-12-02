// Types of marketingAudience.js — the shared recipient filter of every production marketing mail.
export type Eligibility = { ok: true } | { ok: false; reason: string }
export type AudienceProof = Readonly<{ eligibleCount: number }>
export type Audience = Readonly<{ contactIds: readonly string[] }>
export function marketingEligibility(contact: unknown): Eligibility
export function screenContacts<T extends { id: string }>(contacts: readonly T[]): { eligible: T[]; skipped: Record<string, number>; proof: AudienceProof }
export function audienceFrom(proof: AudienceProof, ids: Iterable<string>): Audience
export function testAudienceFor(contactId: string, config?: { testContactId?: string }): Audience
export function assertSendable(audience: unknown): true
