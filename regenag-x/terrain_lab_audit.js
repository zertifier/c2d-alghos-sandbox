// Terrain Lab Input Audit & Pre-Processing Engine (C2D Safe Inspector)
//
// Inspects the lab / terrain data files mounted in the Compute-to-Data pod and
// writes a human-readable audit report WITHOUT exposing any raw values:
//   1. checks that the input directory exists and the files are accessible,
//      have a reasonable size and are readable as UTF-8 text,
//   2. reads every file inside the pod only,
//   3. checks whether each file is valid JSON ("OK" / "no JSON"),
//   4. writes an audit report (text + JSON) with names, sizes, status and
//      aggregate structure info (counts and ratios only, never values).
//
// Raw content previews are printed to the container log only (PREVIEW_CHARS),
// never to the output files. Set PREVIEW_CHARS=0 to disable them completely.

import fs from "fs";
import path from "path";

const INPUT_DIR = process.env.INPUT_DIR || "/data/inputs";
const OUTPUT_DIR = process.env.OUTPUT_DIR || "/data/outputs";
const REPORT_TXT = path.join(OUTPUT_DIR, "terrain_lab_audit.txt");
const REPORT_JSON = path.join(OUTPUT_DIR, "terrain_lab_audit.json");

// Files injected by the C2D runtime that are not lab data.
const SKIP_FILES = new Set(["algoCustomData.json"]);

const PREVIEW_CHARS = Number(process.env.PREVIEW_CHARS ?? 200); // container log only
const MAX_REASONABLE_BYTES = 200 * 1024 * 1024; // above this the file is only stat()-ed
const MIN_REASONABLE_BYTES = 2; // "{}" / "[]" is the smallest meaningful JSON
const MISSING_TOKENS = new Set(["", "na", "n/a", "nan", "null", "-"]);

function formatBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// Aggregate structure of a parsed JSON document. Counts and ratios only.
function describeStructure(json) {
    if (Array.isArray(json)) {
        const info = { topLevel: "array", records: json.length };
        const rows = json.filter((r) => r && typeof r === "object" && !Array.isArray(r));
        if (rows.length > 0) {
            const fields = new Set();
            let cells = 0;
            let missing = 0;
            for (const row of rows) {
                for (const [key, value] of Object.entries(row)) {
                    fields.add(key);
                    cells++;
                    const isMissing =
                        value === null ||
                        value === undefined ||
                        (typeof value === "string" && MISSING_TOKENS.has(value.trim().toLowerCase()));
                    if (isMissing) missing++;
                }
            }
            info.objectRecords = rows.length;
            info.distinctFields = fields.size;
            info.missingValueRatio = cells > 0 ? Number((missing / cells).toFixed(4)) : 0;
        }
        return info;
    }
    if (json && typeof json === "object") {
        const info = { topLevel: "object", keys: Object.keys(json).length };
        // Known containers: report how many items they hold, never their content.
        for (const [key, value] of Object.entries(json)) {
            if (Array.isArray(value)) {
                info.arrays = info.arrays || {};
                info.arrays[key] = value.length;
            }
        }
        return info;
    }
    return { topLevel: typeof json };
}

function inspectFile(fileName) {
    const fullPath = path.join(INPUT_DIR, fileName);
    const entry = { name: fileName, warnings: [] };

    let stats;
    try {
        stats = fs.statSync(fullPath);
    } catch (err) {
        return { ...entry, status: "unreadable", error: err.code || "stat failed" };
    }
    if (!stats.isFile()) {
        return { ...entry, status: "skipped", reason: "not a regular file" };
    }

    entry.sizeBytes = stats.size;
    entry.size = formatBytes(stats.size);

    try {
        fs.accessSync(fullPath, fs.constants.R_OK);
    } catch (err) {
        return { ...entry, status: "unreadable", error: err.code || "not readable" };
    }

    if (stats.size === 0) {
        entry.warnings.push("file is empty (0 bytes)");
        return { ...entry, status: "no JSON", jsonStatus: "no JSON", reason: "empty file" };
    }
    if (stats.size < MIN_REASONABLE_BYTES) entry.warnings.push("file is suspiciously small");
    if (stats.size > MAX_REASONABLE_BYTES) {
        entry.warnings.push(`file is larger than ${formatBytes(MAX_REASONABLE_BYTES)}, content check skipped`);
        return { ...entry, status: "skipped", jsonStatus: "not checked" };
    }

    let buffer;
    try {
        buffer = fs.readFileSync(fullPath);
    } catch (err) {
        return { ...entry, status: "unreadable", error: err.code || "read failed" };
    }

    let text = buffer.toString("utf8");
    if (text.charCodeAt(0) === 0xfeff) {
        entry.warnings.push("UTF-8 BOM found (removed before parsing)");
        text = text.slice(1);
    }
    if (text.includes("�")) entry.warnings.push("encoding problems: invalid UTF-8 sequences found");
    if (text.includes("\u0000")) entry.warnings.push("binary content: NUL bytes found");

    if (PREVIEW_CHARS > 0) {
        // Container log only. Never written to the output files.
        const preview = text.slice(0, PREVIEW_CHARS).replace(/\s+/g, " ");
        console.log(`   preview (${Math.min(PREVIEW_CHARS, text.length)} chars, log only): ${preview}`);
    }

    try {
        const json = JSON.parse(text);
        return {
            ...entry,
            status: entry.warnings.length ? "OK (with warnings)" : "OK",
            jsonStatus: "OK",
            structure: describeStructure(json),
        };
    } catch (err) {
        // The V8 message can quote file content, so only the position is kept.
        const position = /position (\d+)/.exec(err.message)?.[1];
        return {
            ...entry,
            status: "no JSON",
            jsonStatus: "no JSON",
            reason: "invalid JSON, needs technical inspection",
            errorPosition: position !== undefined ? Number(position) : undefined,
        };
    }
}

function renderTextReport(report) {
    const lines = [];
    lines.push("TERRAIN LAB INPUT AUDIT");
    lines.push("=======================");
    lines.push(`Generated at: ${report.generatedAt}`);
    lines.push(`Input directory: ${report.inputDir}`);
    lines.push(`Directory status: ${report.directory.status}`);
    lines.push("");
    lines.push(`Files detected: ${report.summary.filesDetected}`);
    lines.push(`  valid JSON (OK): ${report.summary.ok}`);
    lines.push(`  no JSON: ${report.summary.noJson}`);
    lines.push(`  unreadable / skipped: ${report.summary.unreadableOrSkipped}`);
    lines.push(`  with warnings: ${report.summary.withWarnings}`);
    lines.push(`Ready for downstream analytics: ${report.summary.readyForAnalytics ? "YES" : "NO"}`);
    lines.push("");
    lines.push("FILES");
    lines.push("-----");
    report.files.forEach((f, i) => {
        lines.push(`${i + 1}. ${f.name}`);
        lines.push(`   size: ${f.size ?? "n/a"}`);
        lines.push(`   JSON status: ${f.jsonStatus ?? f.status}`);
        if (f.reason) lines.push(`   note: ${f.reason}`);
        if (f.error) lines.push(`   error: ${f.error}`);
        if (f.errorPosition !== undefined) lines.push(`   parse error near character: ${f.errorPosition}`);
        if (f.structure) {
            const s = f.structure;
            if (s.topLevel === "array") {
                lines.push(`   structure: array with ${s.records} records`);
                if (s.objectRecords !== undefined) {
                    lines.push(
                        `   object records: ${s.objectRecords}, distinct fields: ${s.distinctFields}, ` +
                            `missing values: ${(s.missingValueRatio * 100).toFixed(1)}%`
                    );
                }
            } else if (s.topLevel === "object") {
                lines.push(`   structure: object with ${s.keys} top-level keys`);
                if (s.arrays) {
                    lines.push(
                        `   arrays: ${Object.entries(s.arrays)
                            .map(([k, n]) => `${k} (${n} items)`)
                            .join(", ")}`
                    );
                }
            } else {
                lines.push(`   structure: ${s.topLevel}`);
            }
        }
        f.warnings.forEach((w) => lines.push(`   warning: ${w}`));
    });
    if (report.files.length === 0) lines.push("(no files found)");
    lines.push("");
    lines.push("No raw values are included in this report.");
    return lines.join("\n") + "\n";
}

function main() {
    console.log("🔎 Terrain Lab Input Audit");
    console.log(`📂 Checking directory: ${INPUT_DIR}`);

    const report = {
        generatedAt: new Date().toISOString(),
        inputDir: INPUT_DIR,
        directory: { status: "ok" },
        files: [],
        summary: {},
    };

    let names = [];
    try {
        if (!fs.existsSync(INPUT_DIR)) {
            report.directory = { status: "missing" };
        } else if (!fs.statSync(INPUT_DIR).isDirectory()) {
            report.directory = { status: "not a directory" };
        } else {
            names = fs.readdirSync(INPUT_DIR).filter((n) => !SKIP_FILES.has(n)).sort();
            if (names.length === 0) report.directory = { status: "empty" };
        }
    } catch (err) {
        report.directory = { status: `unreadable (${err.code || err.message})` };
    }

    console.log(`📄 Files to inspect: ${names.length}`);
    for (const name of names) {
        console.log(`🔍 ${name}`);
        report.files.push(inspectFile(name));
    }

    const ok = report.files.filter((f) => f.jsonStatus === "OK").length;
    const noJson = report.files.filter((f) => f.jsonStatus === "no JSON").length;
    const unreadableOrSkipped = report.files.filter((f) => ["unreadable", "skipped"].includes(f.status)).length;
    const withWarnings = report.files.filter((f) => f.warnings.length > 0).length;
    report.summary = {
        filesDetected: report.files.length,
        ok,
        noJson,
        unreadableOrSkipped,
        withWarnings,
        readyForAnalytics:
            report.directory.status === "ok" && report.files.length > 0 && noJson === 0 && unreadableOrSkipped === 0,
    };

    try {
        fs.mkdirSync(OUTPUT_DIR, { recursive: true });
        fs.writeFileSync(REPORT_TXT, renderTextReport(report));
        fs.writeFileSync(REPORT_JSON, JSON.stringify(report, null, 2));
        console.log(`✅ Audit complete. Reports saved to ${REPORT_TXT} and ${REPORT_JSON}`);
    } catch (err) {
        console.log("❌ Could not write the audit report:", err.message);
        process.exitCode = 1;
        return;
    }

    // An unreadable input directory is a failed run; invalid files are a finding, not a failure.
    if (!["ok", "empty"].includes(report.directory.status)) process.exitCode = 1;
}

main();
