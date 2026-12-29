export function safeCell(value: string) {
  const dangerous =
    /^[\s\u0000-\u001f]*[=+\-@]/u.test(value.normalize("NFKC")) ||
    /^[\t\r\n]/.test(value);
  const literal = dangerous ? "'" + value : value;
  return {
    escaped: '"' + literal.replaceAll('"', '""') + '"',
    protected: dangerous,
  };
}
