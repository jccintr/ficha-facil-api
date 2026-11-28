export const sum = (list, fn) => list.reduce((acc, x) => acc + fn(x), 0);
