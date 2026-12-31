/**
 * A name set letter by letter, so it can open up as it comes into focus (the project list, two matters side by side, a way to build in Plugin
 * Studio). A long one wraps, and stays as it is. So does one with anything but separate letters in it: joined scripts, combining marks and
 * emoji would come apart. Whoever holds the name says it whole to a screen reader.
 */
const LONG_NAME = 24;
const SEPARATE_LETTERS = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}\p{P}ー ]+$/u;

/** The letters of a name, word by word; null when it stays whole. */
export function lettersOf(name: string): string[][] | null {
  if (!SEPARATE_LETTERS.test(name) || [...name].reduce((width, letter) => width + (letter.charCodeAt(0) > 0x2e7f ? 2 : 1), 0) > LONG_NAME) return null;
  return name.split(" ").map(word => [...word]);
}

/** Sets `name` in `words`; answers how many letters there are, 0 when it stays whole. Each letter has its place as `--i`. */
export function setLetters(words: HTMLElement, name: string, { word: wordClass, letter: letterClass }: { readonly word: string; readonly letter: string }): number {
  const letters = lettersOf(name);
  if (!letters) return 0;
  let at = 0;
  words.replaceChildren(...letters.flatMap((word, index) => {
    if (index) at += 1;
    const whole = document.createElement("span");
    whole.className = wordClass;
    whole.append(...word.map((letter) => {
      const one = document.createElement("i");
      one.className = letterClass;
      one.style.setProperty("--i", String(at++));
      one.textContent = letter;
      return one;
    }));
    return index ? [" ", whole] : [whole];
  }));
  return [...name].length;
}
