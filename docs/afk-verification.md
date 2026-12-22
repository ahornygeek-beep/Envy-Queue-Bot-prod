# AFK verification (DM first)

Built on the scheduled priority v2 and minute-range CRON fix. AFK is disabled
by default for every queue, including queues that already exist. This feature
adds three independent SQLite tables in migration 0002 and a fourth player statistics table in 0003; it does not rebuild
or replace the existing queue, member, schedule, or priority tables.

The existing /queues set subcommand is already close to Discord's option
limit. The dedicated admin-only /afk commands keep all existing queue options
available and configure each selected queue independently.

## Commands

| Command | Purpose |
| --- | --- |
| /afk set | Select one, some or all queues, then specify only settings to change. |
| /afk get | Show each selected queue's current AFK settings. |
| /afk reset | Restore all defaults or one selected property (including clearing the fallback channel or exemption). |
| /afk cancel | Cancel pending checks for selected queues, optionally for one user. Retains queue positions. |
| /afk history | Last 15 audit events for selected queues in this server. |
| /afk stats | Persistent player counts by Discord user in this server; omit user to list the top 15 by total misses. |
| /afk help | Commands, defaults, examples and behaviour. |

Configure via the Discord slash-command UI:

| Setting | Default | Description |
| --- | --- | --- |
| afk_toggle | False (off) | Enables AFK checking; set True to turn on. |
| afk_threshold | 180 | Minutes since the member's current queue join. |
| afk_response_timeout | 15 | Minutes allowed to respond, beginning after successful delivery. |
| afk_recheck_interval | 60 | Minutes until another check after confirmation, manual cancellation or an unanswered log-only check. |
| afk_reminder | 5 minutes before expiry | Fixed rule, not an editable slash option. For a timeout of 5 minutes or less, the original notification is the only reminder. |
| afk_fallback_channel | None | Text/announcement channel used only when Discord definitively rejects a DM. |
| afk_action | Log | Log, Remove, Both; affects unanswered checks only. |
| afk_exempt_role | None | One actual Discord role OR individual user, selected with a mentionable option. |

Timing inputs are positive whole minutes (1–525600). There is no separate CRON
configuration; the worker scans every 15 seconds and processes up to 50 due
new checks per pass, so high-volume queues may take longer to receive checks.
The bot must be online to process them.

Example: start in Log mode with a 3-hour threshold and a 15-minute response window:
```
/afk set queues:All afk_toggle:True afk_threshold:180 afk_response_timeout:15 afk_recheck_interval:60 afk_fallback_channel:#afk-verification afk_action:Log afk_exempt_role:@VIP
```
Configure the existing /logging set command with the Admin or All scope and
a private administrative log channel if Discord audit notifications are desired.
Use a separate fallback channel the intended members can view and read.
The bot must have View Channel, Send Messages and Read Message History there.

- **Log:** retain an unanswered member, record the audit event, and send an
  alert to the configured administrative logging channel (if configured).
- **Remove:** remove the exact unanswered member from the exact queue after
  confirmed delivery; expiry/removal are recorded in the audit history without
  a separate Discord timeout/removal alert.
- **Both:** remove and send administrative timeout/removal logs.
- Confirmation, cancellation and delivery failures are audited in every action
  mode; the administrative log channel receives those events subject to the
  existing log scope. Audit history is available without a Discord log channel.

## Safeguards

- One persistent challenge per unique queue membership: guild, queue, member
  row, user, original join timestamp and random token are checked. Only the
  target can respond, from the exact verification message/channel.
- DM first. Fallback is attempted only if Discord returns a definitive 4xx
  rejection (except rate limits); ambiguous network/5xx failures are retained
  and retried rather than risking duplicate public prompts.
- Deadline begins only after confirmed successful sending. The same message
  supplies the response period and is edited to include the precise deadline.
  Reminders stay in the original delivery channel and ping only the target
  if using fallback. Unanswered DMs never become public fallback prompts.
- Confirmation preserves join timestamp, priority and position. Leave is
  voluntary; stale requests cannot remove a new membership.
- At expiry, the bot checks the original message via REST (not stale cache),
  validates its buttons, checks guild membership, current exemption,
  config revision, fallback visibility and Call Next participation. If
  mandatory reminder delivery or message access fails, retain the member.
- Call Next suspends AFK checking of the specific called member. The
  existing Call Next system remains independent and continues to enforce its
  own response rules.
- Administrators can cancel active checks. Setting changes invalidate
  pending requests, and disabling stops new checks.
- Pending future deadlines resume unchanged after restart. Deadlines missed
  during downtime, gateway interruption, or substantial worker delay
  (over 45 seconds past deadline) are closed without removal; delivery is
  retried after at least five minutes. An interrupted send is never treated
  as a delivered challenge.
- Buttons are disabled and messages edited with the outcome where accessible.
  A failed edit is retried twice at one-minute intervals; stale buttons are
  always rejected even if the original Discord message cannot be changed.
- Detailed audit records in SQLite are pruned after 30 days during worker scans. Player counters are not pruned.
  /delete-my-data removes the requesting user's AFK records, persistent player counters and personal
  exemptions. Existing Discord log messages are external to the SQLite DB.
- Existing queue removal, display update and role cleanup code is reused.
  The archived removal reason is `afk`.

## Persistent player statistics

Logs of unanswered verifications (in Log or Both mode) include the player's
consecutive missed and total missed counts. The removal event does not increment
either count a second time. Both counters are saved independently of queue
membership and queue audit history and are scoped to Discord server + Discord
user ID, across all queues on that server. Neither is reset by leaving/rejoining
a queue or server while its record is retained, switching queues, deleting
a queue, changing AFK settings, or restarting the bot.

Only a confirmed, delivered, unanswered verification increments both counters.
Successful verification resets the consecutive count only; total missed never
automatically resets. Delivery failures, voluntary departure, cancellations,
interrupted deadlines, and exemptions do not change the counts. Every outcome
is counted atomically with the challenge transition and audit record, so repeated
button presses or scans do not double-count a challenge. If the bot has multiple
queues for the same player, the server-wide counters represent individual
verification outcomes in the order the bot resolves them.

Admins may use `/afk stats user:@Player` or `/afk stats` for the top 15 by
cumulative misses, including players no longer queueing. No public leaderboard
is generated. Aggregates persist after the 30-day audit pruning; removal of all
user data via the existing privacy command or deletion of the guild data removes
the aggregate. Do not describe the aggregate as complete historical data before
installation: migration 0003 backfills only retained unanswered/confirmed events,
so older events already pruned cannot be recovered from the current database.

## Deployment and testing

Use only one running instance of the existing queue bot per database. The
worker is guarded against overlapping scans in one process; multiple replicas
sharing the same DB are not a supported AFK deployment topology. A crash
between Discord delivery and persisting the message can leave an orphan
message, but its token is rejected and it cannot cause removal.

Apply the player-history incremental patch on top of the prior AFK v4 patch. Alternatively, use the combined AFK + player history patch on top of the two earlier scheduled priority and CRON patches. Do not apply both. Neither is intended for the unmodified production snapshot. Back up the existing SQLite database while
the bot is stopped, then rebuild with the same Docker Compose project name
and existing data volume. The current Docker entrypoint applies the migration
before starting the bot. Never delete the data volume to install the feature.

Test first with Log mode and a low threshold (1–2 minutes), a response window
of 6 minutes if testing the five-minute reminder, and a short recheck interval.
Confirm from DMs, block DMs in a test account to exercise fallback, use a different
account to attempt a button click, cancel a pending challenge, leave/rejoin,
start a Call Next request, and test restarting while a challenge is pending.
Only enable Remove or Both after the live Discord tests succeed.

Offline regression tests (actual migration and DB, mocked Discord transport):
```
node --experimental-transform-types --disable-warning=ExperimentalWarning --test --test-force-exit tests/afk.test.mjs tests/scheduled-cron.test.mjs tests/scheduled-priority.test.mjs
npx tsc --noEmit
```
