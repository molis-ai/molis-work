# S-placement-conversion-source

| ID | Invariant (what is refused) | Code | Tests (run in CI) | Tests (local only) |
| --- | --- | --- | --- | --- |
| S-placement-conversion-source | The placement service derives the `molis-source://form/` address from a form it has verified with its owner. A reserved address that the caller gives is invalid, reserved addresses from other sources are ignored, and no responses are written into a data table the target form already has. | `horizontal/placement/src/operations.ts` (`convertPlacement`), `horizontal/placement/src/index.ts` | `tests/work-placement.test.ts`「S-placement-conversion-source: caller URLs cannot bind a conversion to another form's dataset」 | |
