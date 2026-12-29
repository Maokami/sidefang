local api = vim.api
local enabled = require('sidefang.enabled')
local M = {}

function M.enabled() return enabled('live_feedback') end

function M.proof(panel, buf)
  return panel and panel.remaining ~= nil and vim.bo[buf].filetype == 'antt'
    and api.nvim_buf_get_commands(buf, {}).RattleGoals
end

function M.bar(panel, status)
  vim.wo[panel.win].winbar = panel.pinned and ' Sidefang · pinned   p resume   ? help'
    or ' Sidefang · live' .. (status and ' · ' .. status or '') .. '   ? help'
end

function M.cancel(panel)
  local timer = panel.waiting
  if timer and not timer:is_closing() then timer:close() end
  panel.waiting = nil
end

-- The cursor at the end of the burst can differ from the cursor at its start.
-- Read it only when dispatching, after letting completion and typing settle.
function M.queue(panel, win, buf, dispatch)
  if not M.enabled() then return end
  M.cancel(panel)
  panel.serial = panel.serial + 1
  local serial = panel.serial
  panel.follow = buf
  M.bar(panel, 'editing…')
  local timer
  timer = vim.defer_fn(function()
    if panel.waiting ~= timer then return end
    panel.waiting = nil
    -- Entering a different split schedules its own follow before this
    -- timer fires. Only the most recent event may own the panel.
    if panel.serial ~= serial or panel.pinned or not M.enabled() then return end
    local active = api.nvim_get_current_win()
    local source = active == panel.win and win or active
    if api.nvim_win_is_valid(source) and api.nvim_win_get_buf(source) == buf then
      dispatch(source)
    end
  end, panel.warm and 130 or 450)
  panel.waiting = timer
end

-- A complete answer usually has no remaining goal. In a generated view
-- recover its trace from the same revision without starting a second trial.
function M.restore(client, params, trial, finish)
  if not trial.answer or not trial.revision or not trial.ownerOrdinal or not trial.timeline
    or #trial.goals > 0 then return false end
  for _, issue in ipairs(trial.issues or {}) do
    if issue.diagnostic.code == 'hole' then return false end
  end
  local request = vim.tbl_extend('force', params, { cachedOnly = true, remaining = false, revision = trial.revision })
  return client:request('proofline/goals', request, function(err, generated)
    if err or not generated then return finish(nil, trial) end
    if generated.revision ~= trial.revision then
      return finish({ message = 'Sources changed, refresh goals' })
    end
    if generated.ownerOrdinal ~= trial.ownerOrdinal or generated.answer ~= trial.answer
      or not generated.timeline or #(generated.issues or {}) > 0 or #generated.goals ~= 1
      or generated.goals[1].name ~= trial.answer then return finish(nil, trial) end
    generated.issues = trial.issues
    finish(nil, generated, trial)
  end)
end

function M.finish(panel, reply)
  panel.warm = reply.worker == 'ready' or reply.held ~= nil
  if reply.cachedMiss then return M.bar(panel, 'no current trial') end
  if not reply.timeline then return M.bar(panel, 'unavailable') end
  local holes, diagnostics = 0, 0
  for _, issue in ipairs(reply.issues or {}) do
    if issue.diagnostic.code == 'hole' then holes = holes + 1 else diagnostics = diagnostics + 1 end
  end
  local labels = {}
  if holes > 0 then labels[#labels + 1] = holes == 1 and '1 hole' or holes .. ' holes' end
  if diagnostics > 0 then
    labels[#labels + 1] = diagnostics == 1 and '1 diagnostic' or diagnostics .. ' diagnostics'
  end
  if #labels == 0 then labels[1] = #reply.goals > 0 and 'goals reported' or 'no local report' end
  if reply.detached then labels[#labels + 1] = 'detached'
  elseif reply.worker == 'starting' then labels[#labels + 1] = 'worker starting'
  elseif reply.held and not reply.reused then labels[#labels + 1] = 'rechecked' end
  M.bar(panel, table.concat(labels, ' · '))
end
return M
