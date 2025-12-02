#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const chalk = require("chalk");
const { chromium } = require("playwright");

const SUPPORTED_FILTERS = new Set(["veg", "nonveg", "drinks"]);
const PRICE_REGEX =
  /(?:₹|rs\.?|inr|\$|usd|€|eur|£|gbp|cad|aud|¥|jpy|₩|₽|₱|₦|s\$|r\$|د\.إ|ر\.س)\s?[\d,.]+|[\d,.]+\s?(?:inr|usd|eur|gbp|cad|aud|php|sgd|myr|idr)/i;
const DEFAULT_OPTIONS = {
  top: 5,
  timeout: 20000,
  waitAfterLoad: 2500,
  filters: [],
  outputPath: null,
  file: null,
  headless: true,
};

const VEG_KEYWORDS = [
  "veg",
  "paneer",
  "tofu",
  "mushroom",
  "vegetable",
  "vegetarian",
  "salad",
  "falafel",
  "aloo",
  "bhindi",
  "chole",
  "dal",
  "lentil",
  "spinach",
  "palak",
  "corn",
  "cauliflower",
  "gobi",
  "broccoli",
  "cheese",
];

const NON_VEG_KEYWORDS = [
  "chicken",
  "egg",
  "fish",
  "prawn",
  "shrimp",
  "mutton",
  "lamb",
  "beef",
  "pork",
  "bacon",
  "ham",
  "pepperoni",
  "salami",
  "sausage",
  "turkey",
  "duck",
  "anchovy",
  "meat",
];

const DRINK_KEYWORDS = [
  "coffee",
  "tea",
  "latte",
  "cappuccino",
  "espresso",
  "americano",
  "mocha",
  "frapp",
  "milkshake",
  "shake",
  "smoothie",
  "juice",
  "soda",
  "cola",
  "lemonade",
  "mocktail",
  "cocktail",
  "beer",
  "wine",
  "whiskey",
  "rum",
  "vodka",
  "gin",
  "drink",
  "iced",
  "kombucha",
];

(async () => {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      printHelp();
      process.exit(0);
    }

    const urls = await resolveUrls(options);
    if (!urls.length) {
      console.error(
        chalk.red("No Google café/restaurant URLs were provided. Aborting.")
      );
      process.exit(1);
    }

    const browser = await chromium.launch({ headless: options.headless });
    const cafeResults = [];

    for (const url of urls) {
      const result = await scrapeCafeMenu(browser, url, options);
      cafeResults.push(result);
      const statusColor = result.items.length ? chalk.green : chalk.yellow;
      console.log(
        statusColor(
          `✔ Processed ${result.displayName} (${result.items.length} menu item${
            result.items.length === 1 ? "" : "s"
          })`
        )
      );
      if (result.warnings.length) {
        result.warnings.forEach((warning) =>
          console.warn(chalk.yellow(`  • ${warning}`))
        );
      }
      if (result.error) {
        console.error(chalk.red(`  • Error: ${result.error}`));
      }
    }

    await browser.close();

    const filteredResults = cafeResults.map((cafe) => ({
      ...cafe,
      items: applyFilters(cafe.items, options.filters),
    }));

    const globalStats = buildGlobalStats(filteredResults);

    renderSummary(filteredResults, globalStats, options);

    if (options.outputPath) {
      await persistResults(filteredResults, globalStats, options.outputPath);
      console.log(
        chalk.cyan(`Saved detailed breakdown to ${options.outputPath}`)
      );
    }
  } catch (err) {
    console.error(chalk.red(err.stack || err.message));
    process.exit(1);
  }
})();

function parseArgs(rawArgs) {
  const options = { ...DEFAULT_OPTIONS, inlineUrls: [] };

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg.startsWith("--file=")) {
      options.file = arg.split("=")[1];
    } else if (arg === "--file") {
      options.file = rawArgs[++i];
    } else if (arg.startsWith("--filter=")) {
      options.filters = parseFilterList(arg.split("=")[1]);
    } else if (arg === "--filter") {
      options.filters = parseFilterList(rawArgs[++i]);
    } else if (arg.startsWith("--top=")) {
      options.top = toPositiveInt(arg.split("=")[1], DEFAULT_OPTIONS.top);
    } else if (arg === "--top") {
      options.top = toPositiveInt(rawArgs[++i], DEFAULT_OPTIONS.top);
    } else if (arg.startsWith("--out=")) {
      options.outputPath = arg.split("=")[1];
    } else if (arg === "--out") {
      options.outputPath = rawArgs[++i];
    } else if (arg === "--headful") {
      options.headless = false;
    } else if (arg.startsWith("--wait=")) {
      options.waitAfterLoad = toPositiveInt(
        arg.split("=")[1],
        DEFAULT_OPTIONS.waitAfterLoad
      );
    } else if (arg === "--wait") {
      options.waitAfterLoad = toPositiveInt(
        rawArgs[++i],
        DEFAULT_OPTIONS.waitAfterLoad
      );
    } else if (arg.startsWith("--timeout=")) {
      options.timeout = toPositiveInt(
        arg.split("=")[1],
        DEFAULT_OPTIONS.timeout
      );
    } else if (arg === "--timeout") {
      options.timeout = toPositiveInt(
        rawArgs[++i],
        DEFAULT_OPTIONS.timeout
      );
    } else if (arg) {
      options.inlineUrls.push(arg);
    }
  }

  return options;
}

function parseFilterList(value = "") {
  return value
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter((token) => SUPPORTED_FILTERS.has(token));
}

async function resolveUrls(options) {
  const urls = [...options.inlineUrls];
  if (options.file) {
    const absolutePath = path.resolve(process.cwd(), options.file);
    const content = await fs.promises.readFile(absolutePath, "utf-8");
    content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .forEach((line) => urls.push(line));
  }

  return Array.from(
    new Set(
      urls
        .map(normalizeUrl)
        .filter(Boolean)
        .map((url) => url.trim())
    )
  );
}

function normalizeUrl(url) {
  if (!url) return null;
  let normalized = url.trim();
  if (!/^https?:\/\//i.test(normalized)) {
    normalized = `https://${normalized}`;
  }
  try {
    const parsed = new URL(normalized);
    if (!parsed.searchParams.has("hl")) {
      parsed.searchParams.set("hl", "en");
    }
    return parsed.toString();
  } catch (_) {
    return normalized;
  }
}

async function scrapeCafeMenu(browser, url, options) {
  const page = await browser.newPage();
  const warnings = [];
  let error = null;
  const metadata = {
    title: url,
    address: null,
    lines: [],
  };

  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: options.timeout });
    await page.waitForLoadState("networkidle", { timeout: options.timeout }).catch(() => {});
    await page.waitForTimeout(options.waitAfterLoad);
    Object.assign(metadata, await page.evaluate(extractPageMetadata));
  } catch (err) {
    error = `Failed to load page: ${err.message}`;
  } finally {
    await page.close();
  }

  const items = buildMenuItems(metadata.lines);
  if (!items.length && !error) {
    warnings.push("No obvious menu items were found; selectors may need tuning.");
  }

  return {
    url,
    displayName: metadata.title || url,
    address: metadata.address,
    items: annotateMenuItems(items),
    warnings,
    error,
  };
}

function extractPageMetadata() {
  const title =
    document.querySelector('meta[property="og:title"]')?.content ||
    document.querySelector("meta[name='og:title']")?.content ||
    document.title;
  const address =
    document.querySelector('meta[property="og:description"]')?.content || null;
  const scopes =
    Array.from(
      document.querySelectorAll(
        "[aria-label*='menu' i],[data-section-id*='menu' i],section[aria-labelledby*='menu']"
      )
    ) || [];

  const containers = scopes.length ? scopes : [document.body];
  const lines = [];

  containers.forEach((node) => {
    node.innerText
      .split("\\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .forEach((line) => lines.push(line));
  });

  return { title, address, lines };
}

function buildMenuItems(lines) {
  const items = [];
  const seen = new Set();

  for (let i = 0; i < lines.length; i++) {
    const nameCandidate = lines[i];
    const inline = extractInlineMenuLine(nameCandidate);
    if (inline) {
      const key = normalizeDishName(inline.name);
      if (!seen.has(key)) {
        items.push({
          name: sanitizeDishName(inline.name),
          description: null,
          priceText: inline.priceText,
          priceValue: parseNumericPrice(inline.priceText),
          currency: extractCurrency(inline.priceText),
        });
        seen.add(key);
      }
      continue;
    }

    if (!looksLikeDishName(nameCandidate)) continue;
    let priceIndex = -1;
    const descriptionChunks = [];

    for (let j = i + 1; j < Math.min(lines.length, i + 5); j++) {
      const line = lines[j];
      if (isPrice(line)) {
        priceIndex = j;
        break;
      }
      if (looksLikeDescription(line)) {
        descriptionChunks.push(line);
      } else {
        break;
      }
    }

    if (priceIndex === -1) continue;

    const normalizedKey = normalizeDishName(nameCandidate);
    if (seen.has(normalizedKey)) {
      i = priceIndex;
      continue;
    }

    const priceText = lines[priceIndex];
    items.push({
      name: sanitizeDishName(nameCandidate),
      description: descriptionChunks.join(" ") || null,
      priceText,
      priceValue: parseNumericPrice(priceText),
      currency: extractCurrency(priceText),
    });
    seen.add(normalizedKey);
    i = priceIndex;
  }

  return items;
}

function annotateMenuItems(items) {
  return items.map((item) => {
    const tags = classifyDish(item.name);
    return { ...item, tags };
  });
}

function applyFilters(items, filters) {
  if (!filters?.length) return items;
  return items.filter((item) =>
    item.tags.some((tag) => filters.includes(tag))
  );
}

function buildGlobalStats(cafeResults) {
  const frequency = new Map();

  cafeResults.forEach((cafe) => {
    cafe.items.forEach((item) => {
      const key = normalizeDishName(item.name);
      if (!frequency.has(key)) {
        frequency.set(key, {
          name: item.name,
          tags: item.tags,
          count: 0,
          prices: [],
        });
      }
      const entry = frequency.get(key);
      entry.count += 1;
      if (typeof item.priceValue === "number") {
        entry.prices.push(item.priceValue);
      }
    });
  });

  const ranked = Array.from(frequency.values())
    .sort((a, b) => b.count - a.count)
    .map((entry) => ({
      ...entry,
      averagePrice:
        entry.prices.length > 0
          ? Number(
              (entry.prices.reduce((sum, value) => sum + value, 0) /
                entry.prices.length).toFixed(2)
            )
          : null,
    }));

  return { ranked };
}

function renderSummary(cafeResults, globalStats, options) {
  console.log("\\n" + chalk.bold("Per-café breakdown:"));
  cafeResults.forEach((cafe) => {
    console.log(
      chalk.cyan(`\\n${cafe.displayName}`) +
        chalk.gray(`  (${cafe.url})`)
    );
    if (cafe.address) {
      console.log(chalk.gray(`  ${cafe.address}`));
    }
    if (!cafe.items.length) {
      console.log(chalk.yellow("  No menu items matched the current filters."));
      return;
    }

    const totals = summarizeByTag(cafe.items);
    console.log(
      chalk.green(
        `  ${cafe.items.length} item${cafe.items.length === 1 ? "" : "s"} (${totals.veg} veg / ${totals.nonveg} non-veg / ${totals.drinks} drinks)`
      )
    );

    const topItems = cafe.items.slice(0, options.top);
    topItems.forEach((item) => {
      const tags = item.tags.length ? ` [${item.tags.join(", ")}]` : "";
      console.log(
        `   • ${item.name}${tags} — ${item.priceText}${
          item.description ? ` (${item.description})` : ""
        }`
      );
    });
  });

  const topGlobal = globalStats.ranked.slice(0, options.top);
  if (topGlobal.length) {
    console.log("\\n" + chalk.bold("Most common dishes across all cafés:"));
    topGlobal.forEach((item, index) => {
      const tags = item.tags.length ? ` [${item.tags.join(", ")}]` : "";
      const price =
        typeof item.averagePrice === "number"
          ? ` (avg price ~ ${item.averagePrice.toFixed(2)})`
          : "";
      console.log(` ${index + 1}. ${item.name}${tags} — seen ${item.count} time(s)${price}`);
    });
  }
}

async function persistResults(cafeResults, globalStats, outputPath) {
  const absolutePath = path.resolve(process.cwd(), outputPath);
  const payload = {
    generatedAt: new Date().toISOString(),
    cafes: cafeResults,
    global: globalStats,
  };
  await fs.promises.writeFile(
    absolutePath,
    JSON.stringify(payload, null, 2),
    "utf-8"
  );
}

function summarizeByTag(items) {
  return items.reduce(
    (acc, item) => {
      if (item.tags.includes("veg")) acc.veg += 1;
      if (item.tags.includes("nonveg")) acc.nonveg += 1;
      if (item.tags.includes("drinks")) acc.drinks += 1;
      return acc;
    },
    { veg: 0, nonveg: 0, drinks: 0 }
  );
}

function classifyDish(name) {
  const normalized = name.toLowerCase();
  const tags = new Set();

  if (DRINK_KEYWORDS.some((keyword) => normalized.includes(keyword))) {
    tags.add("drinks");
  }
  if (NON_VEG_KEYWORDS.some((keyword) => normalized.includes(keyword))) {
    tags.add("nonveg");
  }
  if (
    !tags.has("nonveg") &&
    (VEG_KEYWORDS.some((keyword) => normalized.includes(keyword)) ||
      /\\bveg\\b/.test(normalized) ||
      normalized.includes("(v)"))
  ) {
    tags.add("veg");
  }

  // Default to veg when explicitly marked as "pure veg" and no meat keywords found.
  if (
    !tags.size &&
    normalized.includes("pure veg") &&
    !NON_VEG_KEYWORDS.some((keyword) => normalized.includes(keyword))
  ) {
    tags.add("veg");
  }

  return Array.from(tags);
}

function looksLikeDishName(text) {
  if (!text || text.length < 3) return false;
  const lower = text.toLowerCase();
  if (/^(menu|overview|popular|photos?|order|direction|call)/i.test(text)) {
    return false;
  }
  if (isPrice(text)) return false;
  if (/(served all day|temporary closed|hours)/i.test(text)) return false;
  return /[a-z]/i.test(lower);
}

function looksLikeDescription(text) {
  if (!text) return false;
  const lower = text.toLowerCase();
  return (
    lower.length > 5 &&
    !isPrice(text) &&
    !lower.includes("menu") &&
    !/^[A-Z\\s]+$/.test(text)
  );
}

function extractInlineMenuLine(text) {
  if (!text) return null;
  const match = text.match(PRICE_REGEX);
  if (!match) return null;
  const priceText = match[0].trim();
  const name = text.replace(priceText, "").replace(/[-–—]+$/, "").trim();
  if (!name || !/[a-z]/i.test(name)) return null;
  return { name, priceText };
}

function isPrice(value) {
  if (!value) return false;
  return PRICE_REGEX.test(value.replace(/\s+/g, " "));
}

function extractCurrency(text) {
  if (!text) return null;
  const match = text.match(/(₹|rs\\.?|inr|\\$|usd|€|eur|£|gbp|cad|aud|¥|jpy|₩|₽|₱|₦|s\\$|r\\$)/i);
  return match ? match[0].toUpperCase() : null;
}

function parseNumericPrice(text) {
  if (!text) return null;
  const cleaned = text.replace(/[,]/g, "");
  const match = cleaned.match(/(-?\\d+(?:\\.\\d+)?)/);
  return match ? Number(match[1]) : null;
}

function sanitizeDishName(name) {
  return name.replace(/\\s+/g, " ").trim();
}

function normalizeDishName(name) {
  return sanitizeDishName(name)
    .toLowerCase()
    .replace(/[^a-z0-9\\s]/g, "")
    .replace(/\\s+/g, " ")
    .trim();
}

function toPositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function printHelp() {
  console.log(`
Usage:
  node tools/menuAnalyzer.js <googleMapUrl1> <googleMapUrl2> ... [options]

Options:
  --file <path>        Read additional URLs (one per line) from a file.
  --filter <list>      Comma-separated filters: veg, nonveg, drinks.
  --top <n>            Number of top dishes to display per café (default 5).
  --out <path>         Save the JSON result to the given path.
  --wait <ms>          Extra wait time after load before scraping (default 2500).
  --timeout <ms>       Navigation timeout per page (default 20000).
  --headful            Show the browser window for debugging.
  -h, --help           Show this help message.\n`);
}
