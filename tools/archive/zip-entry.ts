/**
 * How entries of written ZIP files say where they come from: Unix, as ordinary files (rw-r--r--). With DOS, fflate's default, the
 * unzip command of macOS and Linux takes names for an old code page and can't extract those with letters like "ğ" or "你".
 */
export const UNIX_ENTRY = { os: 3, attrs: 0o100644 << 16 } as const;
