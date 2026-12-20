/** Up to two initials from the profile name, else the first letter of the e-mail address. */
export function initialsOf(name: string | null | undefined, email: string | null | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length > 0) {
    const pick = words.length > 1 ? [words[0], words[words.length - 1]] : [words[0]];
    return pick
      .map((w) => Array.from(w)[0])
      .join('')
      .toLocaleUpperCase('en-GB');
  }
  return (Array.from(email?.trim() ?? '')[0] ?? '?').toLocaleUpperCase('en-GB');
}
