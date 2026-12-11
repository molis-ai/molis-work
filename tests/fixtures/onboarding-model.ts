/** Responses at onboarding's Host model port. Batch notes carry text and proposals carry the checked value. */
export const onboardingText = (value: string) => ({ value, validateResult() {} });

export function onboardingProposal(title: string, body: string, cited: string[]) {
  const structured = { title, body, cited };
  return { ...onboardingText(JSON.stringify(structured)), structured };
}
