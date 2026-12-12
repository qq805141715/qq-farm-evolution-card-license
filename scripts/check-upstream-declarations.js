#!/usr/bin/env node
/**
 * Upstream declaration loss detector.
 *
 * Why this exists:
 * `git merge -X ours` resolves conflicts hunk-by-hunk in favour of our side.
 * When upstream both *reformats* a region and *adds a declaration* in it, the
 * added declaration can be dropped while the code that references it survives
 * the merge. The result is a file that parses fine but throws
 * `ReferenceError: X is not defined` the first time that code path runs.
 *
 * That is exactly how `WECHAT_UI_VERSION` disappeared on 2026-12-10 and left
 * the bot unable to boot after a restart, while the already-running process
 * looked healthy. Syntax checks cannot catch it and no test covered it.
 *
 * What it checks:
 * For every file upstream touched between --base and --theirs, collect the
 * identifiers upstream declares on *added* lines, then verify that our merged
 * tree still declares each of those identifiers somewhere in the same file.
 * It compares by declared name rather than by exact line text, so intentional
 * rewrites of the same declaration (private update-source allowlist, card
 * licence quota checks, ...) are not reported.
 *
 * Only *declarations* are compared. Missing plain logic lines are ignored:
 * they may be deliberate private divergences and are covered by
 * `audit-card-license-sync.js`.
 *
 * Usage:
 *   node scripts/check-upstream-declarations.js --base <ref> --theirs <ref> --ours <ref>
 *
 * Exit code 1 means: do not push this merge. Fix the loss first, then re-run.
 */
'use strict';

const cp = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = cp.execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const ALLOWLIST_FILE = path.join(ROOT, 'scripts', 'upstream-decl-allowlist.json');

// Files whose contents can hold executable declarations.
const CODE_EXT = new Set(['.js', '.cjs', '.mjs', '.ts', '.tsx', '.jsx', '.vue']);

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i += 1) {
        const token = argv[i];
        if (!token.startsWith('--')) continue;
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) out[key] = true;
        else { out[key] = next; i += 1; }
    }
    return out;
}

function git(args, opts = {}) {
    return cp.execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
}

function readFileAt(ref, file) {
    try {
        return git(['show', `${ref}:${file}`]);
    } catch {
        return null;
    }
}

/** Collect identifier names declared by a block of source text. */
function declaredNames(source) {
    const names = new Set();
    if (!source) return names;

    // const NAME / let NAME / var NAME
    for (const m of source.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?:=|;|,|:|\))/g)) {
        names.add(m[1]);
    }
    // const { a, b: c = 1 } = ... / const [x, y] = ...
    for (const m of source.matchAll(/\b(?:const|let|var)\s*[{[]([\s\S]{0,400}?)[}\]]\s*=/g)) {
        for (const part of m[1].split(',')) {
            const cleaned = part.split('=')[0];
            if (cleaned.includes(':')) {
                const alias = cleaned.split(':').pop().trim();
                if (/^[A-Za-z_$][\w$]*$/.test(alias)) names.add(alias);
            } else {
                const plain = cleaned.replace(/\.\.\./g, '').trim();
                if (/^[A-Za-z_$][\w$]*$/.test(plain)) names.add(plain);
            }
        }
    }
    // function NAME( / async function NAME( / function* NAME(
    for (const m of source.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g)) names.add(m[1]);
    // class NAME
    for (const m of source.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
    // import NAME from / import { a, b as c }
    for (const m of source.matchAll(/\bimport\s+([A-Za-z_$][\w$]*)\s*(?:,|from)/g)) names.add(m[1]);
    for (const m of source.matchAll(/\bimport\s*\{([^}]*)\}/g)) {
        for (const part of m[1].split(',')) {
            const alias = part.includes(' as ') ? part.split(' as ').pop() : part;
            const name = alias.trim();
            if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
        }
    }
    return names;
}

/** Added lines per file between base and theirs. */
function addedLinesByFile(base, theirs) {
    const diff = git(['diff', '--unified=0', '--no-color', `${base}..${theirs}`]);
    const result = new Map();
    let current = null;
    for (const line of diff.split('\n')) {
        if (line.startsWith('diff --git ')) {
            const m = line.match(/ b\/(.+)$/);
            current = m ? m[1] : null;
            if (current && !result.has(current)) result.set(current, []);
            continue;
        }
        if (!current) continue;
        if (line.startsWith('+++') || line.startsWith('---')) continue;
        if (line.startsWith('+')) result.get(current).push(line.slice(1));
    }
    return result;
}

function loadAllowlist() {
    if (!fs.existsSync(ALLOWLIST_FILE)) return [];
    try {
        const parsed = JSON.parse(fs.readFileSync(ALLOWLIST_FILE, 'utf8'));
        return Array.isArray(parsed.entries) ? parsed.entries : [];
    } catch (err) {
        throw new Error(`cannot parse ${ALLOWLIST_FILE}: ${err.message}`);
    }
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    const theirs = String(args.theirs || 'upstream/main');
    const ours = String(args.ours || 'HEAD');
    let base = args.base ? String(args.base) : null;

    // The window must cover exactly the commits upstream added since we last
    // merged, so the base is the merge base of the caller's base and upstream.
    //
    // Do not require the base to be an ancestor of theirs: our main carries
    // private commits, so our pre-merge HEAD is essentially never an ancestor of
    // upstream's tip. Rejecting it in that case degrades this guard to an empty
    // comparison that always prints OK - a false negative, worse than no guard.
    // That is what happened on the 2026-12-12 sync run before this was fixed.
    //
    // Resolving through merge-base also preserves the quiet-run property: when
    // upstream has nothing new the window is empty, so no line of ours can be
    // reported as an upstream declaration we lost.
    if (base) base = git(['merge-base', base, theirs]).trim();
    else base = git(['merge-base', ours, theirs]).trim();

    const allowlist = loadAllowlist();
    const allowed = new Set(allowlist.map(entry => `${entry.file}::${entry.name}`));

    const added = addedLinesByFile(base, theirs);
    const findings = [];
    let checkedFiles = 0;
    let checkedNames = 0;

    for (const [file, lines] of added) {
        if (!CODE_EXT.has(path.extname(file).toLowerCase())) continue;
        if (!lines.length) continue;
        checkedFiles += 1;

        const upstreamNames = declaredNames(lines.join('\n'));
        if (!upstreamNames.size) continue;

        const oursSource = readFileAt(ours, file);
        if (oursSource === null) {
            // Upstream added a brand-new file we do not have at all.
            for (const name of upstreamNames) {
                findings.push({ file, name, reason: 'file missing in merged tree' });
            }
            continue;
        }
        const ourNames = declaredNames(oursSource);
        for (const name of upstreamNames) {
            checkedNames += 1;
            if (ourNames.has(name)) continue;
            if (allowed.has(`${file}::${name}`)) continue;
            findings.push({ file, name, reason: 'declaration lost during merge' });
        }
    }

    const header = `upstream ${base}..${theirs} vs ours ${ours}: ${checkedFiles} code files, ${checkedNames} declarations checked`;
    if (!findings.length) {
        console.log(`OK  ${header}`);
        console.log('No upstream declaration was lost in the merge.');
        return 0;
    }

    console.error(`FAIL  ${header}`);
    console.error(`${findings.length} upstream declaration(s) are missing from the merged tree.`);
    console.error('A missing declaration usually throws "X is not defined" at runtime,');
    console.error('and the process can keep running old code until the next restart.\n');
    for (const f of findings) {
        console.error(`  ${f.file}`);
        console.error(`    - ${f.name}  (${f.reason})`);
    }
    console.error('\nFix the merge so the declaration survives, then re-run this check.');
    console.error(`If the omission is deliberate, add {"file","name","reason"} to ${path.relative(ROOT, ALLOWLIST_FILE)}.`);
    return 1;
}

process.exit(main());
