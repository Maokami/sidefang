local outcomes = {
  fits = 'Fits selected hole only', goals = 'Unfinished term', refused = 'Term refused', undecided = 'Inconclusive',
}

return function(app, add, show_before)
  add('Local checker · ' .. (outcomes[app.kind] or 'Inconclusive'))
  if app.reason then add(app.reason) end
  if show_before then
    for _, goal in ipairs(app.before or {}) do add('Before · ' .. goal.claim) end
  end
  if app.kind == 'goals' then
    for _, goal in ipairs(app.after) do
      add('After' .. (goal.name and ' ?' .. goal.name or '') .. ' · ' .. goal.claim)
    end
  end
  if app.expected then add('Expected · ' .. app.expected) end
  if app.actual then add('Found · ' .. app.actual) end
end
