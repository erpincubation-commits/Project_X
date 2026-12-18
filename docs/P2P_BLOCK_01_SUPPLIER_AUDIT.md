# Block 1: supplier qualification audit

Reviewed 18 December 2026. This block contains five related engineering deliverables, not five of the original 60 broad problem areas. Completion in source does not imply deployment, legal compliance or business acceptance.

1. A permission-scoped endpoint reads retained qualification events, newest first, with a 200-event display cap and explicit truncation indicator.
2. The qualification screen loads and refreshes a readable event timeline, including recorded name/contact-change reasons and evidence references where present.
3. Reviewers can load supplier master history alongside qualification history; switching suppliers or changing the qualification clears the displayed snapshots.
4. Supplier privacy access extracts include the current qualification and retained history, with a 10,000-event interactive limit and no partial result beyond it. Operators must review sensitive and third-party data before disclosure.
5. Tests cover permitted and denied access, ordering and truncation, privacy extract contents and limit, non-persistence of extract content in retry responses, and desktop history/supplier switching.

These controls do not verify supplier identity, documents, registration or bank details. External registries, bank controls, historic data quality, policy adoption and global legal/accounting requirements remain open. See [the problem map](P2P_BUSINESS_PROBLEM_MAP.md) and [global release plan](GLOBAL_P2P_RELEASE_PLAN.md). The maintained [user guide](USER_GUIDE.md) describes operating steps. Update the server and desktop together; no schema migration is added. Backups, deployed state and acceptance remain separate operator responsibilities.
