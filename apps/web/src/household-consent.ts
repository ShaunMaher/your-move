/**
 * The words of Settings › Household that the legal review owns (06 §9.2, Q20; alpha A33): the
 * adult confirmation, the consent a managing adult gives for a child profile, and the privacy
 * page's "For kids and grown-ups" section with the audience statement (06 §9.1, 08 §5).
 *
 * LEGAL: pending. Every string here is a placeholder in plain language, written to the content
 * 06 §9.2 requires, until the legal review of Q20 replaces it (10, A37). The consent wording and
 * `CHILD_CONSENT_VERSION` in `@your-move/shared` change together: raising the version asks every
 * managing adult to give the new consent.
 */

/**
 * "I'm <ADULT_AGE> or older" (07 §1, 06 §9.2): the age only, which is all the stored record holds;
 * parental responsibility is the consent screen's to confirm. LEGAL: pending.
 */
export function adultConfirmationLabel(adultAge: number): string {
  return `I'm ${String(adultAge)} or older`;
}

/** One paragraph of the consent screen: a heading and what it says. */
export interface ConsentPart {
  readonly heading: string;
  readonly text: string;
}

/**
 * The consent screen for one child profile (06 §9.2): who runs the instance and how to reach
 * them, what is kept and why, who sees it, the adult's rights, and the confirmation of parental
 * responsibility. LEGAL: pending.
 */
export function consentParts(appName: string, operatorContact: string): readonly ConsentPart[] {
  return [
    {
      heading: "Who runs this",
      text: `${appName} is run by the people at ${operatorContact}. Ask them anything about your child's profile.`,
    },
    {
      heading: "What we keep",
      text: "The name you pick for your child; their games and moves; the devices signed in to the profile and their browser type; and, in security records, a scrambled form of the device's network address.",
    },
    {
      heading: "Why",
      text: "Only to run the games. No advertising, no analytics, and nothing is shared with anyone else.",
    },
    {
      heading: "Who sees it",
      text: "You, and the people you let your child play with. Your child plays only with people you allow.",
    },
    {
      heading: "What you can do",
      text: 'You can delete the profile at any time. Deleting it takes your child out of their games (resigning, or leaving the ones not started yet) and removes the profile, its devices, its blocks, its household links and its settings; games shared with others keep a "Deleted player" in their place.',
    },
  ];
}

/** The confirmation the adult ticks, never pre-ticked (06 §9.2). LEGAL: pending. */
export const CONSENT_CONFIRMATION =
  "I have parental responsibility for this child, or the permission of the person who does, and I agree to the above.";

/**
 * The privacy page's "For kids and grown-ups" section and audience statement (06 §9.1, Q20g,
 * Q20j), shown only while the instance offers child profiles. LEGAL: pending.
 */
export function kidsAndGrownUps(appName: string): readonly string[] {
  return [
    `${appName} is for friends and family. Child profiles are for children whose parent or carer has an account here.`,
    "A grown-up sets up each child profile and picks who the child can play with. The child plays games and sees the names of the people they play with. We don't ask a child for anything: no age, no real name, no photo, no school and no location.",
    "We keep the name the grown-up picks, the child's games and moves, which devices are signed in, and security records with a scrambled network address. We use it only to run the games: no advertising, no analytics and no sharing.",
    "The grown-up can delete the profile at any time, which takes the child out of their games and deletes the profile. To ask about what we keep, contact the people who run this site.",
  ];
}
