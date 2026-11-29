const EN_FILLERS = [
  "\\bum+\\b",
  "\\buh+m*\\b",
  "\\berm+\\b",
  "\\bah+m*\\b",
  "\\bhmm+\\b",
  "\\bmhm+\\b",
  "\\blike,\\s",
  "\\byou know\\b",
  "\\bi mean\\b",
  "\\bbasically\\b",
  "\\bsort of\\b",
  "\\bkind of\\b",
  "\\bactually\\b",
  "\\bright\\?",
  "\\bokay so\\b",
  "\\bso yeah\\b",
];

const HI_FILLERS = [
  "\\bmatlab\\b",
  "\\btoh\\b",
  "\\byaar\\b",
  "\\bekdum\\b",
  "\\bhaan ji\\b",
  "\\bachha\\b",
  "\\bbasically\\b",
  "\\btheek hai\\b",
];

const EN_RE = new RegExp(EN_FILLERS.join("|"), "gi");
const HI_RE = new RegExp(HI_FILLERS.join("|"), "gi");

export function stripFillers(text: string): { text: string; removed: number } {
  let removed = 0;
  const count = () => {
    removed++;
    return " ";
  };

  let out = text.replace(EN_RE, count).replace(HI_RE, count);
  out = out
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/^[\s,.;:!?–-]+/, "")
    .trim();

  return { text: out, removed };
}
