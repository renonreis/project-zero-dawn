// Code owners are every `@login` named in CODEOWNERS. Team entries (`@org/team`),
// emails and comments are ignored. A missing file gives an empty list, which means
// that nothing but green can be cleared.

export function parseCodeOwners(text: string | undefined): string[] {
  if (text === undefined) return [];
  const owners = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.split("#")[0] ?? "";
    // The first token is the path pattern; owners follow it.
    for (const token of line.trim().split(/\s+/).slice(1)) {
      const match = /^@([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\[bot\])?)$/.exec(token);
      if (match?.[1]) owners.add(match[1].toLowerCase());
    }
  }
  return [...owners];
}
