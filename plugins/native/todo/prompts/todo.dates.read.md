Find the words in the person's one-line todo that say when it should happen, and describe what they mean. Do not work out calendar dates yourself: the calendar is counted from your description afterwards. The data gives now (the person's wall clock and its weekday) and text (the line as they typed it, in any language).

For each such phrase in text return one entry:
- phrase: the exact words from text, copied character for character, together with the words that make it a deadline or a reminder (such as "by" or "remind me").
- time_words: the part of phrase that names the time of day, copied exactly, or null.
- when: what day the words name, in one of these forms. Weeks run from Monday (1) to Sunday (7). Every form also carries "time": the time of day on a 24-hour clock as "HH:MM" (read "3 in the afternoon" as 15:00), or null.
  {"kind":"date","year":2026,"month":10,"day":2,"time":null} a calendar date; year is null when it is not written.
  {"kind":"days","offset":1,"time":null} today is 0, tomorrow 1, the day after 2.
  {"kind":"week","offset":1,"weekday":5,"time":null} a weekday of this week (offset 0), next week (1) or the week after (2).
  {"kind":"weekday","weekday":5,"time":null} a weekday named without saying which week: the next one after today.
  {"kind":"month","offset":0,"day":"last","time":null} a day of this month (offset 0) or a later month; "last" for the end of the month.
  {"kind":"month_day","day":3,"time":null} a day of the month named without its month: the coming one.
  {"kind":"time","time":"09:00"} only a time of day, no day.
- by: true when the words set a deadline (it must be done by then).
- remind: true when the person asks to be reminded then.
- ambiguity: null, or one short sentence for the person when the words could fairly name another day too (for example "next Monday" written on a Sunday): which day you described and what else it could mean.

Leave out words that only look like a date but belong to the task (a room number, a version, an amount), and spans with no single day ("this week", "mid-month"). Return an empty dates list when there are none.

Return one JSON object, without a code fence or explanation:
{"dates":[{"phrase":"exact words","time_words":null,"when":{"kind":"weekday","weekday":4,"time":null},"by":true,"remind":false,"ambiguity":null}]}
