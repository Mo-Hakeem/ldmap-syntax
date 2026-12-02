# MemMap (`ldmap-syntax`) — Code & Feature Review (`v0.5.0`)

A technical review of **MemMap — Linker Map Analyzer** (`map_syntax_ext` v0.5.0) covering **code/UX findings** and **recommended new features**.

---

## 1. Findings (Bugs, Edge Cases & Improvements)

### 1.1 64-bit address truncation in webview `hex()`
- **Where:** `src/webview.ts` (`hex`, lines 195–197)
- **What happens:** `hex(n)` uses `(n >>> 0).toString(16).toUpperCase().padStart(8, '0')`, which truncates any address > 32 bits (such as 64-bit MSVC `0000000140001010` or 64-bit ARMv8/RISC-V GNU LD addresses) to its lower 32 bits.
- **Fix:** Format using `BigInt` or `Math.floor(n / 0x100000000)` / `n.toString(16)` without `>>> 0`.

### 1.2 GNU LD `isNoLoad` heuristic & input-section regexes
- **Where:** `src/parser.ts` (lines 794, 810, 856, 860–863)
- **What happens:**
  - `isNoLoad` (`/(?:^\.bss|^\.noinit|zero|noinit|stack|heap)/i`) misclassifies any section containing `zero` (e.g., `.text.zero_table`) as NOLOAD so its LMA is ignored in region `used`, while custom uninitialized sections (e.g., `.my_nvram`, `.sbss`) are missed.
  - Single-line (`line 794`) and wrapped (`line 810`) GNU input-section regexes require **exactly one** leading whitespace character (`/^\s.../` without `+`), and wrapped line 1 rejects non-dot input sections.
- **Fix:** Use stricter section-name prefixes/attributes for `isNoLoad` and allow `\s+` indentation in input-section regexes.

### 1.3 Fragile toolchain auto-detection & incomplete MSVC support
- **Where:** `src/parser.ts` (`parseLinkerMap`, lines 515–540; `parseMsvcMap`, lines 503–505)
- **What happens:**
  - `text.includes('ARM Linker')` or `text.includes('MEMORY CONFIGURATION')` runs before GNU LD checks, so a GNU `.map` file mentioning those strings in a path or comment can be misrouted.
  - `parseMsvcMap` always returns `regions: []` and `objects: []` (never calling `buildObjectSummaries`).
- **Fix:** Match structural line anchors at the start of the file/header for toolchain dispatch and populate object summaries for MSVC maps.

### 1.4 Baseline diff (`BASE`) collisions & missing added/removed indicators
- **Where:** `src/webview.ts` (lines 276–281, 363–366)
- **What happens:** `baseSecMap` keys sections solely by `x.name`, overwriting duplicate section names and hiding newly added or removed sections. Object diffs only compare `total` (not `text`/`rodata`/`data`/`bss`), and `Symbols`/`Discarded` tabs have no diffing.
- **Fix:** Key sections by `name + addr` (or index/region), explicitly flag `Added` / `Removed` sections, and show per-bucket object deltas.

### 1.5 GNU-only text editor providers, large-file memory, and thin tests
- **Where:** `src/extension.ts` (`LdMapSymbolProvider`, `LdMapHoverProvider`, lines 19–107, 133–143); `test/parser.test.js`
- **What happens:**
  - Outline symbols and hover only support GNU LD format, giving no outline for TI, IAR, Keil, or MSVC maps.
  - Multi-megabyte AUTOSAR/SoC `.map` files are parsed synchronously and embedded as full JSON into the webview.
  - `test/parser.test.js` only asserts `symbols.length > 0` and `!warning` without verifying section addresses, `discardedBytes`, `crossRefs`, or `archiveMembers`.

---

## 2. Recommended New Features

1. **Linker-Script-to-Map Cross-Link & Budget Alerts**: Pair `.map` regions with `.ld`/`.sct`/`.icf` budgets and configurable safety thresholds (e.g., 85% Flash / 80% RAM), with click-to-jump from a section to its raw `.map` or `.ld` line.
2. **Alignment Padding (`*fill*` / `PAD` / `--HOLE--`) Waste Analyzer**: Aggregate all alignment holes per output section and object file to spotlight costly MPU/MMU page alignments.
3. **Interactive Memory Map / Address-Space Treemap**: Visual 2D Flash/RAM layout showing VMA vs. LMA copy footprint, gaps, and hierarchical `module -> object -> symbol` treemap.
4. **C++ Demangling & AUTOSAR Module Grouping**: Built-in Itanium/ARM C++ demangler and folder/library/AUTOSAR BSW module grouping (`Com`, `Dcm`, `Os`, `Drivers`).
5. **Dedicated Baseline Diff Tab**: Show added/removed symbols, moved sections, newly pulled-in archive members (`--gc-sections` regressions), and top-10 size growth offenders.
6. **Vector/MPU Alignment & `COMMON` Diagnostics**: Warn on misaligned vector tables, oversized `.bss`/`.noinit` buffers, and `COMMON` symbols (`-fno-common` check).

---

## 3. Suggested Priority Order

| Priority | Item | Effort | Impact |
| :--- | :--- | :--- | :--- |
| **P0** | Fix 64-bit `hex()` truncation & GNU `isNoLoad` / `\s+` regexes | Small | Correctness on 64-bit & GNU maps |
| **P0** | Harden `parseLinkerMap` toolchain detection | Small | Prevents misrouted `.map` files |
| **P1** | Expand `test/parser.test.js` across all 5 toolchains | Small | Prevents parser regressions |
| **P1** | Full Baseline Diff (added/removed sections & object buckets) | Medium | Better build-to-build regression checks |
| **P2** | `*fill*` / padding waste analyzer + C++ demangling | Medium | High daily firmware value |
| **P3** | `.ld` cross-link + 2D memory treemap | Medium–Large | Deep embedded workflow integration |
