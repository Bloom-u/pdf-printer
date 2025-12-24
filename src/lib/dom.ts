export const qs = <T extends Element>(selector: string) =>
  document.querySelector<T>(selector);

export const qsa = <T extends Element>(selector: string) =>
  Array.from(document.querySelectorAll<T>(selector));
