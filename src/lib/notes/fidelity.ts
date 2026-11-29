export type Fidelity = "turbo" | "balanced" | "max";

export interface FidelityProfile {
  label: string;
  hint: string;
  maxTopics: number;
  pointsPerTopic: number;
  factsPerTopic: number;
  takeaways: number;
  digestChars: number;
}

export const FIDELITY: Record<Fidelity, FidelityProfile> = {
  turbo: {
    label: "Turbo",
    hint: "Fastest and cheapest. One API call. Best for very long videos and free API tiers.",
    maxTopics: 20,
    pointsPerTopic: 5,
    factsPerTopic: 6,
    takeaways: 5,
    digestChars: 45_000,
  },
  balanced: {
    label: "Balanced",
    hint: "Default. Keeps most detail while staying safe on free tiers.",
    maxTopics: 45,
    pointsPerTopic: 8,
    factsPerTopic: 10,
    takeaways: 6,
    digestChars: 120_000,
  },
  max: {
    label: "Max detail",
    hint: "Most faithful. Uses more tokens and time, still a fraction of the raw transcript.",
    maxTopics: 90,
    pointsPerTopic: 12,
    factsPerTopic: 14,
    takeaways: 8,
    digestChars: 260_000,
  },
};

export function isFidelity(value: unknown): value is Fidelity {
  return value === "turbo" || value === "balanced" || value === "max";
}
