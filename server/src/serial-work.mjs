/** Return this call's failure to its caller, but let the next call run after it. */
export function enqueue(owner, work) {
  const result = owner.tail.then(work);
  owner.tail = result.catch(() => {});
  return result;
}
