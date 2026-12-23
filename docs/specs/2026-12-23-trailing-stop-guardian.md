# Trailing stop guardian 0.1.0

## Goal

Plan, monitor and journal a protective stop for an existing position on six exchanges, using public SDK methods or a bundled twelve-market fixture.

## Decisions

Use decimal strings at I/O boundaries. Treat size as venue order units and apply the contract multiplier for notional. Keep the watermark, breakeven latch and last acknowledged stop across resumes. Require matching run configuration, explicit live confirmation and a journaled order identity before private mutations. Persist intents before network calls and fail closed on ambiguous outcomes. Use a single-host exclusive file lock for journal mutations. A bounded watch leaves its last stop in place.

## Acceptance criteria

All twelve markets expose price, rules and candles. Stops obey venue precision, directional rounding, activation, breakeven, hysteresis, cooldown and caps. Dry runs use public methods only. Cancel previews and status work offline. The MIT ESM package installs from both a tarball and Git and exposes the CLI and typed API.

## Test plan

Exercise SDK-shaped mocks, ATR and ratchet sequences, crash and contention cases, live gates and ownership, and CLI subprocesses with TCP blocked. Run typecheck, build, offline tests and package verification. Supply a separate opt-in public smoke script for the twelve markets.
