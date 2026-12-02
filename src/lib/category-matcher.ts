import {
  categories,
  normalize,
  normalizeCategoryPair,
} from "./categories";
import { isMerchantKeyword, detectDetail } from "./purchase-dimensions";
import type { CategoryRule, ParsedDraft } from "@/types";

type Match = Pick<
  ParsedDraft,
  "category" | "subcategory" | "confidence" | "matchSource" | "matchedKeyword"
>;

type Candidate = {
  word: string;
  category: string;
  subcategory: string;
  source: "exact" | "alias";
};

type FuzzyMatch<T> = {
  value: T;
  score: number;
  keyword: string;
};

export function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const old = row[j];
      row[j] = Math.min(
        row[j] + 1,
        row[j - 1] + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      prev = old;
    }
  }
  return row[b.length];
}

function builtInCandidates(): Candidate[] {
  const list: Candidate[] = [];
  for (const category of categories) {
    for (const word of category.words) {
      list.push({
        word: normalize(word),
        category: category.name,
        subcategory: "",
        source: "exact",
      });
    }
    for (const word of category.aliases) {
      list.push({
        word: normalize(word),
        category: category.name,
        subcategory: "",
        source: "alias",
      });
    }
    for (const subcategory of category.subcategories ?? []) {
      for (const word of subcategory.words) {
        list.push({
          word: normalize(word),
          category: category.name,
          subcategory: subcategory.name,
          source: "exact",
        });
      }
      for (const word of subcategory.aliases) {
        list.push({
          word: normalize(word),
          category: category.name,
          subcategory: subcategory.name,
          source: "alias",
        });
      }
    }
  }
  return list.sort((a, b) => {
    const aMarketplaceChannel =
      isMerchantKeyword(a.word) || (a.category === "购物" && a.subcategory === "其他购物");
    const bMarketplaceChannel =
      isMerchantKeyword(b.word) || (b.category === "购物" && b.subcategory === "其他购物");

    // Marketplace names describe where something was bought, not what it was.
    // When a concrete item/category keyword is also present, let the object win.
    const aSpecificItem = Boolean(a.subcategory) && !aMarketplaceChannel;
    const bSpecificItem = Boolean(b.subcategory) && !bMarketplaceChannel;
    if (aSpecificItem !== bSpecificItem) {
      return aSpecificItem ? -1 : 1;
    }
    if (Boolean(a.subcategory) !== Boolean(b.subcategory)) {
      return a.subcategory ? -1 : 1;
    }
    if (aMarketplaceChannel !== bMarketplaceChannel) {
      return aMarketplaceChannel ? 1 : -1;
    }
    return b.word.length - a.word.length;
  });
}

const candidates = builtInCandidates();
const genericSingleCharacterWords = new Set(["酒", "饼", "书"]);
const genericWordConfusions: Record<string, string[]> = {
  酒: ["料酒", "碘酒", "药酒"],
};

function matchesBuiltInWord(text: string, word: string) {
  if (genericSingleCharacterWords.has(word)) {
    const matchesGenericWord = text === word || text.endsWith(word);
    const hasConfusingCompound = genericWordConfusions[word]?.some((compound) =>
      text.endsWith(compound),
    );
    return matchesGenericWord && !hasConfusingCompound;
  }
  return text.includes(word);
}

function fuzzyWindowMatch(text: string, keyword: string): number {
  const keywordCharacters = Array.from(keyword);
  const textCharacters = Array.from(text);
  if (keywordCharacters.length < 3 || textCharacters.length < keywordCharacters.length - 1)
    return 0;

  let bestScore = 0;
  const shortestWindow = Math.max(2, keywordCharacters.length - 1);
  const longestWindow = Math.min(textCharacters.length, keywordCharacters.length + 1);
  for (let windowLength = shortestWindow; windowLength <= longestWindow; windowLength++) {
    for (let start = 0; start + windowLength <= textCharacters.length; start++) {
      const window = textCharacters.slice(start, start + windowLength).join("");
      const editDistance = distance(window, keyword);
      if (editDistance > 1) continue;

      if (
        keywordCharacters.length === 3 &&
        windowLength !== 3 &&
        !(windowLength === 2 && window === keyword.slice(0, 2))
      ) {
        continue;
      }

      const score = 1 - editDistance / Math.max(windowLength, keywordCharacters.length);
      const threshold = /^[a-z]+$/.test(keyword)
        ? 0.78
        : keywordCharacters.length === 3
          ? 0.66
          : 0.72;
      if (score >= threshold) bestScore = Math.max(bestScore, score);
    }
  }
  return bestScore;
}

function findFuzzyMatch<T>(
  text: string,
  values: T[],
  keywordOf: (value: T) => string,
  pairOf: (value: T) => string,
): FuzzyMatch<T> | undefined {
  const matches = values
    .map((value) => ({ value, keyword: keywordOf(value) }))
    .filter((candidate) => candidate.keyword.length >= 3)
    .map((candidate) => ({
      ...candidate,
      score: fuzzyWindowMatch(text, candidate.keyword),
    }))
    .filter((candidate) => candidate.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.keyword.length - a.keyword.length,
    );

  const best = matches[0];
  if (!best) return undefined;

  const competingMatch = matches.find(
    (candidate) =>
      pairOf(candidate.value) !== pairOf(best.value) &&
      best.score - candidate.score < 0.08,
  );
  if (competingMatch) return undefined;

  return best;
}

function categoryPair(candidate: Candidate) {
  return `${candidate.category}\u0000${candidate.subcategory}`;
}

function rulePair(rule: CategoryRule) {
  const pair = normalizeCategoryPair(rule.category, rule.subcategory);
  return `${pair.category}\u0000${pair.subcategory}`;
}

export function matchCategory(
  input: string,
  rules: CategoryRule[] = [],
): Match {
  const text = normalize(input);
  const product = candidates.find(
    (candidate) =>
      !isMerchantKeyword(candidate.word) &&
      matchesBuiltInWord(text, candidate.word),
  );
  const groceryDetail = detectDetail(input, "生鲜买菜");
  const rule = [...rules]
    .sort((a, b) => b.normalizedKeyword.length - a.normalizedKeyword.length)
    .find(
      (candidate) =>
        candidate.normalizedKeyword &&
        matchesBuiltInWord(text, candidate.normalizedKeyword) &&
        (!isMerchantKeyword(candidate.normalizedKeyword) ||
          (!product && !groceryDetail)),
    );
  if (rule) {
    const pair = normalizeCategoryPair(rule.category, rule.subcategory);
    return {
      ...pair,
      confidence: 1,
      matchSource: "user_rule",
      matchedKeyword: rule.keyword,
    };
  }

  const fuzzyRule = findFuzzyMatch(
    text,
    rules,
    (candidate) => candidate.normalizedKeyword,
    rulePair,
  );
  if (fuzzyRule) {
    const pair = normalizeCategoryPair(
      fuzzyRule.value.category,
      fuzzyRule.value.subcategory,
    );
    return {
      ...pair,
      confidence: fuzzyRule.score,
      matchSource: "user_rule",
      matchedKeyword: fuzzyRule.value.keyword,
    };
  }

  if (groceryDetail && (!product || product.subcategory === "生鲜买菜" || product.word === "水果" || product.word === "蔬菜")) {
    return { category: "餐饮", subcategory: "生鲜买菜", confidence: 0.98, matchSource: "exact", matchedKeyword: groceryDetail };
  }
  const found = candidates.find((c) => matchesBuiltInWord(text, c.word));
  const fuzzyCandidate = findFuzzyMatch(
    text,
    found
      ? candidates.filter(
          (candidate) =>
            candidate.word.length > found.word.length &&
            candidate.word.startsWith(found.word),
        )
      : candidates,
    (candidate) => candidate.word,
    categoryPair,
  );

  if (
    fuzzyCandidate &&
    (!found || fuzzyCandidate.score >= 0.72)
  ) {
    return {
      category: fuzzyCandidate.value.category,
      subcategory: fuzzyCandidate.value.subcategory,
      confidence: fuzzyCandidate.score,
      matchSource: "fuzzy",
      matchedKeyword: fuzzyCandidate.keyword,
    };
  }

  if (found)
    return {
      category: found.category,
      subcategory: found.subcategory,
      confidence: 0.98,
      matchSource: found.source,
      matchedKeyword: found.word,
    };

  return {
    category: "其他",
    subcategory: "",
    confidence: 0,
    matchSource: "fallback",
    matchedKeyword: "",
  };
}
