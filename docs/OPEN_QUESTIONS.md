# Open questions (owner to answer — do NOT block on these)

Use the default in brackets until answered, and record answers in `DECISIONS.md`.

1. **Level mapping** MKCA names → levels 1–10? [Basic 1=1 … Intermediate 2=8, 9–10 Advanced]
2. **Unused classes at month end** — carry over or expire? [expire; quota is per month]
3. **Over quota** — allow approving a class beyond the quota? [allow, flag "over quota"]
4. **Make-up / cancelled / holiday classes** — do they count against quota? [only approved attendance counts]
5. **Mid-month joiners / extra classes purchased** — how is quota set? [admin sets manually, source = manual]
6. **Coordinator** — is it its own role or an Admin with designation "Coordinator"? [Admin + designation]
7. **PIN length** for page locks? [6 digits]
8. **Does Super Admin need the PIN too?** [yes]
9. **Email provider** for PIN recovery (Resend, Brevo, Gmail SMTP…)? [pluggable; console in dev]
10. **Fees module** default ON or OFF? Currency only INR? Fee due day (for "overdue")? [ON, INR, no due day yet]
11. **Who changes the "Enable Required Details" toggles** — Admin too, or Super Admin only? [Admin + Super Admin]
12. **Final UI/branding**: logo, colours, fonts. [neutral tokens until provided]
13. **Parent portal, WhatsApp/SMS reminders, PDF receipts** — later phase? [out of scope for now]
14. **Academy-specific scheduler rules** (named coordinator, specific student exception records, fixed October baseline) — keep as data/config, not code? [move to config tables during the port]
15. **Hosting plan**: Render paid tier for the scheduler (free tier sleeps)? [handle cold start gracefully]
