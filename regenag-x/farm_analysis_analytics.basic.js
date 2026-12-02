// Farm & Field Structural Analyzer (Baseline Terrain Metrics Engine)
//
// Counts farms, fields, lab analyses and measurements in structured farm data
// ({ "farms": [ { "fields": [ { "analysis": [ { "date", "measurements": [] } ] } ] } ] })
// and writes anonymous summary statistics to /data/outputs/result.txt as ONE valid JSON object.
// Raw values are never printed or exported: only counts and averages leave the pod.

import fs from "fs";
import path from "path";

const inputDir = process.env.INPUT_DIR || "/data/inputs";
const outputDir = process.env.OUTPUT_DIR || "/data/outputs";
const outputFile = path.join(outputDir, "result.txt");

// Files injected by the C2D runtime that are not datasets.
const SKIP_FILES = new Set(["algoCustomData.json"]);

const asArray = (v) => (Array.isArray(v) ? v : []);

// Adds one dataset to the running totals. Returns false when the file has no "farms" array.
function accumulateFarmsData(data, totals) {
    if (!data || !Array.isArray(data.farms)) return false;

    totals.farmsCount += data.farms.length;
    for (const farm of data.farms) {
        for (const field of asArray(farm && farm.fields)) {
            totals.fieldsCount++;
            for (const analysis of asArray(field && field.analysis)) {
                totals.analysesCount++;
                totals.analysisDates.add(analysis && analysis.date);
                totals.totalMeasurements += asArray(analysis && analysis.measurements).length;
            }
        }
    }
    return true;
}

function main() {
    console.log("📊 Farms Data Analysis");
    console.log(`📂 Checking directory: ${inputDir}`);

    if (!fs.existsSync(inputDir)) {
        console.log(`❌ Directory ${inputDir} doesn't exist.`);
        process.exitCode = 1;
        return;
    }

    const files = fs
        .readdirSync(inputDir)
        .filter((name) => !SKIP_FILES.has(name))
        .filter((name) => fs.statSync(path.join(inputDir, name)).isFile())
        .sort();

    console.log(`📄 Found files: ${files.length}`);
    if (files.length === 0) console.log("⚠️ Directory is empty");

    const totals = {
        farmsCount: 0,
        fieldsCount: 0,
        analysesCount: 0,
        totalMeasurements: 0,
        analysisDates: new Set(),
    };
    let filesProcessed = 0;
    let filesSkipped = 0;

    files.forEach((file, index) => {
        const filePath = path.join(inputDir, file);
        // Names and sizes only: file content is never written to the log.
        console.log(`  ${index + 1}. ${file} (${fs.statSync(filePath).size} bytes)`);

        let parsed;
        try {
            parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
        } catch {
            console.log("   ⚠️ Not valid JSON, skipped");
            filesSkipped++;
            return;
        }

        if (accumulateFarmsData(parsed, totals)) {
            filesProcessed++;
        } else {
            console.log("   ⚠️ No \"farms\" array found, skipped");
            filesSkipped++;
        }
    });

    const avgMeasurements =
        totals.analysesCount > 0 ? totals.totalMeasurements / totals.analysesCount : 0;

    const result = {
        farmsCount: totals.farmsCount,
        fieldsCount: totals.fieldsCount,
        uniqueAnalysisDates: totals.analysisDates.size,
        analysesCount: totals.analysesCount,
        totalMeasurements: totals.totalMeasurements,
        avgMeasurements: avgMeasurements.toFixed(2),
        filesProcessed,
        filesSkipped,
    };

    console.log("📊 Farms Data Analysis Report");
    console.log("---------------------------------");
    console.log(`🌾 Number of farms: ${result.farmsCount}`);
    console.log(`🌱 Number of fields: ${result.fieldsCount}`);
    console.log(`📅 Unique analysis dates: ${result.uniqueAnalysisDates}`);
    console.log(`🧪 Total analyses: ${result.analysesCount}`);
    console.log(`⚗️ Total measurements: ${result.totalMeasurements}`);
    console.log(`⚗️ Average number of measurements per analysis: ${result.avgMeasurements}`);

    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(outputFile, JSON.stringify(result, null, 2));
    console.log("✅ Analysis complete. Results saved to result.txt");
}

try {
    main();
} catch (err) {
    console.log("❌ Error:", err.message);
    process.exitCode = 1;
}
