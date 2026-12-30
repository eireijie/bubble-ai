// Telling the things in a window apart well enough to find one again after it moved or changed: which of
// those with the same role and name it is, how many there are, and what's next to it. When that no longer
// fits, it isn't guessed: a mark on the wrong button is worse than none.

const keyOf = (e) => `${e.role}\u0000${e.name}`;

/** Each element with which one of its kind it is (`nth` of `count`) and what's on either side. */
function numbered(elements) {
  const counts = new Map();
  const found = elements.map((e) => {
    const key = keyOf(e);
    const nth = counts.get(key) ?? 0;
    counts.set(key, nth + 1);
    return { element: e, key, nth };
  });
  const beside = (i, step) => {
    for (let j = i + step; j >= 0 && j < elements.length; j += step) {
      const other = elements[j];
      if (found[j].key !== found[i].key && (other.name || other.value)) return other.name || other.value;
    }
    return "";
  };
  return found.map((x, i) => ({ ...x, count: counts.get(x.key), beside: `${beside(i, -1)}\u0000${beside(i, 1)}` }));
}

/**
 * The thing `was` (one of `numbered`) in a fresh list of the same window, or null when unsure: another
 * number of them, or something else beside the one that's there now, when that's what told them apart.
 * `retitled`: the window is showing something else, so a look-alike is no proof.
 */
function findAgain(was, elements, { retitled = false } = {}) {
  const same = numbered(elements).filter((x) => x.key === was.key);
  if (same.length !== was.count) return null;
  const found = same[was.nth];
  const beside = found.beside !== was.beside;
  return beside && (was.count > 1 || retitled || !was.element.name) ? null : found.element;
}

module.exports = { numbered, findAgain };
