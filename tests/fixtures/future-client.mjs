export default function mount({ root, view }) {
  root.textContent = view.initial.data.title;
}
