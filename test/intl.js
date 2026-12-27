// The first date or number a process words in a language loads that language's data: a quarter of a second on an idle
// PC, many on a busy one, all of it charged to whichever test comes first. Imported by the tests that word some, so
// it happens before their clocks start.
new Date(0).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
;(1000).toLocaleString('en-US')
