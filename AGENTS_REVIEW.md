# Review instructions

- Check that changed declarations match the public API, including supported
  values, optional properties, nullability, and return types. Use linked public
  documentation when available.
- Flag changes that break existing TypeScript consumers and show an example of
  the affected usage. Pay particular attention to narrowing accepted inputs,
  adding required properties, and changing overload resolution.
- Check for unintended declaration merging or name collisions. Workerd
  combines the files in `definitions/` with its runtime declarations, so a
  reference may resolve elsewhere in the combined output.
