import { t } from "@molis-ai/molis-work-plugin-sdk/ui";

export default function mount(host) {
  const title = document.createElement("h1");
  title.textContent = t.text("pierpost.name");
  const summary = document.createElement("p");
  summary.textContent = t.text("pierpost.summary");
  const example = document.createElement("p");
  example.textContent = t.text("pierpost.example");
  host.root.replaceChildren(title, summary, example);
}
