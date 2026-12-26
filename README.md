# Email Delivery Agent

The final send step of an outreach campaign. Connect your mailbox in workspace settings and install this agent from the marketplace. Start it directly or through the Email Outreach Agent with an approved draft bundle, a confirmed recipient list, a campaign ID and, optionally, the sender address. The outreach agent embeds the preparation steps and keeps the send at its top level.

## Before you send

Enter one test address and allow the test on its own publish card. The first approved email goes there with "[Test] " before its subject. With the development-mode recipient override on, the test goes to the override address.

The send card opens only when the host records an `ok` outcome for that exact test email and revision. If the test fails, the agent shows the reason when available. It also distinguishes a test that was never tried from one whose result is unknown. In all three cases the run stops before sending to the list.

The send card shows the sending mailbox, each recipient and subject, the emails and the test address. Look at the test email first. If it did not arrive or is not right, choose "Do not allow". The other emails are not test-sent, so read them on that card. Declining either card ends the run without sending to the list.

The typed address must be one email address and must differ from each listed recipient address after trimming and lowercasing. Another spelling, a forwarding or a group address that reaches a recipient is not recognised, so that person would get the test.

## Send results

After approval, the model calls `email_send` once per approved email using only its two IDs. The host fills in the address, subject and text from the card. The agent reports counts from the host's record: the sent count always, every other line only when its count is above 0. For example, a run with five approved emails might show

```text
Sent: 1
Failed: 2
ben@example.org: Mailbox full
cy@example.org: No reason given.
Not tried: 1
Result not known: 1
```

**Sent** means the connector accepted the email without an error. Delivery remains unconfirmed. **Failed** lists each address with its recorded reason or the fallback shown above. Unused emails count as **Not tried**. Used emails with an unknown or missing outcome count as **Result not known**. If the decision was used as a whole, every email without an explicit success or failure counts as unknown.

After displaying the report, the agent updates the filed recipient records with `sendStatus` and includes `sendFailureReason` only for a failure with a recorded reason. If several approved emails match one record, the first applicable status wins in this order — `unknown`, `failed`, `not_tried`, `sent`. A record with no matching email gets `not_tried`.

The calling agent receives `decisionUsedWhole` and the original `sendItems` in card order. Each item carries `artifactId`, `representationRevisionId` and `used`. Used items include `usedAt` and an `outcome` of `ok`, `error` or `unknown`. Only failed items with a stored reason include `error`.

## Works with

- The Email Connector (`@cinatra-ai/email-connector`), a version whose `email_send` fills each bound value from the Recipients line that carries the email's artifact id, and that offers `email_sender_addresses_list`
- A Cinatra host that holds `email_send` calls for a released publish decision item by item and serves per-email outcomes through `run_decision_items_used`

## Sender and addresses

- If the calling agent supplies no sender, the agent lists the addresses you may send from and asks you to pick one. A supplied sender must be one email address or the run ends before anything is filed.
- Use ASCII letters, digits and signs only. Write an international domain in its `xn--` form, for example `me@xn--mller-kva.example`.
