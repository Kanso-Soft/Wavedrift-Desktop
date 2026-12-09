/**
 * Normalizes text for search by stripping diacritical marks (accents, macrons, umlauts, etc.),
 * converting special ligatures (æ -> ae, œ -> oe, ß -> ss, ø -> o, etc.), and folding Cyrillic ё -> е.
 */
export function foldDiacritics(str: string): string {
  if (!str) return "";
  return str
    .replace(/[ёЁ]/g, (m) => (m === "Ё" ? "Е" : "е"))
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[øØ]/g, (m) => (m === "Ø" ? "O" : "o"))
    .replace(/[æÆ]/g, (m) => (m === "Æ" ? "Ae" : "ae"))
    .replace(/[œŒ]/g, (m) => (m === "Œ" ? "Oe" : "oe"))
    .replace(/ß/g, "ss")
    .replace(/[đĐ]/g, (m) => (m === "Đ" ? "D" : "d"))
    .replace(/[łŁ]/g, (m) => (m === "Ł" ? "L" : "l"))
    .toLowerCase();
}

/**
 * Splits query into tokens and checks if every token appears in the target text
 * (ignoring case, diacritics, accents, and word order).
 */
export function matchesSearchTokens(target: string, query: string): boolean {
  if (!query.trim()) return true;
  const foldedTarget = foldDiacritics(target);
  const foldedQuery = foldDiacritics(query);
  const tokens = foldedQuery
    .split(/[\s\-_/\\|,;:()[\]{}"']+/)
    .map((t) => t.trim())
    .filter(Boolean);

  if (tokens.length === 0) return true;
  return tokens.every((token) => foldedTarget.includes(token));
}
