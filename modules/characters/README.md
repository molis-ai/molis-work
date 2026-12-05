# Characters

Characters owns personal roles, their membership in each project and the native launches made with them. The Home library is `characters/characters.sqlite`. Each original has one current record. A project member stores its original ID, the sections it overrides and the original section values it last acknowledged.

The editor saves directly. It can restore the preceding field values through the same save action from the workbench undo toast. For a member, changing the original and which sections follow it is one transaction. Settings, Assistant and Coding read the same catalog. A new round resolves the current role. A running round uses the instructions and tools admitted at its start. The Host checks the actor, project and original when resolving a member and checks live authority before effects.

An imported role retains the selected local source files. Native launches resolve `character_id`, capture the selected content for the run, and reuse the run for a repeated request. Deleting a project clears its memberships, defaults, adoption receipts and native run records. The personal originals stay in the Home library.

## 开发要求

- Register actions and their public shapes in `packages/contracts/src/modules/characters.ts` and `modules/characters/src/actions.ts`. Bind them to the owner in `action-bindings.ts`.
- Check the existing `asset:edit:character:<id>` grant through the Host's unified permission service for edits. A change affecting both a member and its original must satisfy both grants.
- Keep the member's following, local overrides and acknowledgement of upstream changes independent for the work style and capability sections. New work can select only an active role in its own scope.
- Verify storage, owner isolation, member behavior, admission and native launch using the Character unit and Host tests. Public API changes also require the contract snapshot.
