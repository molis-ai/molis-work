import { mountEvaluation } from "./page.js";
import { addEvaluationStyles } from "./styles.js";

const mounted = new WeakMap<HTMLElement, () => void>();
const bind = (scope: ParentNode) => {
  const roots = scope instanceof HTMLElement && scope.matches("[data-evaluation-settings]")
    ? [scope]
    : [...scope.querySelectorAll<HTMLElement>("[data-evaluation-settings]")];
  for (const root of roots) {
    const again = mounted.get(root);
    if (again) again();
    else {
      addEvaluationStyles();
      mounted.set(root, mountEvaluation(root));
    }
  }
};
bind(document);
document.addEventListener("molis-work:settings-embed", (event) => bind((event as CustomEvent<{ root?: ParentNode }>).detail?.root ?? document));
