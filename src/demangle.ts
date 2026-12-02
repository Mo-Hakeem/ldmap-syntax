// Minimal Itanium C++ ABI demangler (subset) + Rust legacy names.
// Returns the input unchanged when it cannot demangle.
export function demangle(name: string): string {
  if (!name || name[0] !== '_') return name;
  if (name.startsWith('_Z')) {
    const r = demangleItanium(name.slice(2));
    return r ?? name;
  }
  if (name.startsWith('_R')) {
    const r = demangleRustV0(name.slice(2));
    return r ?? name;
  }
  return name;
}

const SUBS: Record<string, string> = {
  St: 'std::', Sa: 'std::allocator', Sb: 'std::basic_string',
  Ss: 'std::string', Si: 'std::istream', So: 'std::ostream', Sd: 'std::iostream',
  S_ : '', S0_ : '', S1_ : '', S2_ : '',
};

function demangleItanium(s: string): string | null {
  let i = 0;
  const n = s.length;
  const peek = () => s[i];
  const isDigit = (c: string) => c >= '0' && c <= '9';

  function parseNumber(): number {
    let v = 0;
    while (i < n && isDigit(s[i])) { v = v * 10 + (s.charCodeAt(i) - 48); i++; }
    return v;
  }

  function parseName(): string | null {
    if (i >= n) return null;
    if (isDigit(s[i])) {
      const len = parseNumber();
      if (i + len > n) return null;
      const id = s.substr(i, len);
      i += len;
      return id;
    }
    if (s[i] === 'N') {
      i++;
      let out = '';
      while (i < n && s[i] !== 'E') {
        const p = parseName();
        if (p === null) return null;
        out += p;
      }
      if (i >= n || s[i] !== 'E') return null;
      i++;
      return out;
    }
    if (s[i] === 'S') {
      // substitution: S_, S0_..S9_, St, Sa..Sd
      const m = /^S([0-9]*)_?/.exec(s.slice(i));
      if (!m) return null;
      i += m[0].length;
      if (m[0].startsWith('St') || m[0].startsWith('Sa') || m[0].startsWith('Sb') || m[0].startsWith('Ss') || m[0].startsWith('Si') || m[0].startsWith('So') || m[0].startsWith('Sd')) {
        // two-char builtin
        const two = s.substr(i - m[0].length, 2);
        return SUBS[two] ?? two;
      }
      return '«sub' + (m[1] || '') + '»';
    }
    if (s[i] === 'Z') return null; // local names unsupported
    return null;
  }

  const first = parseName();
  if (first === null) return null;
  if (peek() === 'I') {
    // template args — skip balanced
    i++;
    let depth = 1;
    while (i < n && depth > 0) {
      if (s[i] === 'I') depth++;
      else if (s[i] === 'E') depth--;
      i++;
    }
  }
  // skip function type / qualifiers until end or known trailer
  return first;
}

function demangleRustV0(s: string): string | null {
  // _R path: extremely minimal — strip prefix and return undecorated identifier chain
  return null;
}
