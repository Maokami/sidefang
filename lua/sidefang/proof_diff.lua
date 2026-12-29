local api = vim.api
local M = {}
local clip = require('sidefang.focus').clip
local group = api.nvim_create_augroup('SidefangProofDiff', { clear = true })
local limit = 512 * 1024

local function show(lines)
  vim.lsp.util.open_floating_preview(lines, 'diff', {
    border = 'rounded', title = ' Sidefang · read-only proof comparison ', max_width = 100, max_height = 28,
    close_events = { 'CursorMoved', 'CursorMovedI', 'InsertCharPre', 'TextChanged' },
  })
end

local function compare(buf, previous)
  local file = api.nvim_buf_get_name(buf)
  if api.nvim_buf_get_offset(buf, api.nvim_buf_line_count(buf)) > limit then
    return vim.notify('Sidefang · proof comparison limited to 512 KiB')
  end
  local after = table.concat(api.nvim_buf_get_lines(buf, 0, -1, true), '\n') .. '\n'
  local before = previous
  if not before then
    local stat = vim.uv.fs_stat(file)
    if stat and stat.type == 'file' and stat.size <= limit then
      local ok, saved = pcall(vim.fn.readfile, file)
      if ok then before = table.concat(saved, '\n') .. '\n' end
    end
  end
  local lines = { vim.fs.basename(file) .. ' · source only · no theorem verdict' }
  if before then
    local diff = (vim.text.diff or vim.diff)(before, after, { ctxlen = 2 })
    table.insert(lines, previous and 'Previous snapshot → current buffer' or 'Saved file → current buffer')
    if diff == '' then table.insert(lines, 'No line changes') end
    vim.list_extend(lines, vim.split(diff, '\n', { plain = true, trimempty = true }))
  else
    table.insert(lines, 'Saved text unavailable · captured current buffer for the next comparison')
  end
  show(lines)
  return after
end

local function inputs(client)
  local stamps = {}
  for buf in pairs(client.attached_buffers) do
    if api.nvim_buf_is_loaded(buf) then
      stamps[buf] = { vim.uri_from_bufnr(buf), api.nvim_buf_get_changedtick(buf) }
    end
  end
  return stamps
end

local function overlay(result, params, encoding)
  local range, pos = result.range, params.position
  local first, last = range.start, range['end']
  if first.line ~= pos.line or last.line ~= pos.line or pos.character < first.character
    or pos.character >= last.character then return end
  local line = api.nvim_get_current_line()
  local left = vim.str_byteindex(line, encoding, first.character, true)
  local right = vim.str_byteindex(line, encoding, last.character, true)
  if vim.str_utfindex(line, encoding, left) ~= first.character or vim.str_utfindex(line, encoding, right) ~= last.character
    or line:sub(left + 1, right) ~= result.original or result.original:sub(1, 1) ~= '?' then return end
  return { '-' .. line, '+' .. line:sub(1, left) .. params.term .. line:sub(right + 1) }
end

local outcomes = {
  fits = 'Fits selected hole only', goals = 'Unfinished term', refused = 'Term refused', undecided = 'Inconclusive',
}
local reports = {
  otherHoles = 'Only other holes reported', atCandidate = 'Diagnostic at candidate', inconclusive = 'Inconclusive',
}

local function evidence(lines, result)
  local function add(text)
    table.insert(lines, clip(text:gsub('[\r\n]', ' '), 400))
  end
  local trial = result.evidence or {}
  local label = reports[trial.kind] or 'Inconclusive'
  if result.detached == true then label = 'Detached preview'
  elseif result.detached ~= false then label = 'Unavailable · scope unknown'
  elseif result.passed == true and not result.evidence then label = 'Temporary check passed' end
  add('Temporary overlay · ' .. label)
  if not trial.kind and not result.passed and result.status then add(result.status) end
  for i, issue in ipairs(trial.issues or {}) do
    if i > 5 then add('… more diagnostics'); break end
    add(('  %s:%d · %s'):format(issue.file, issue.diagnostic.range.start.line + 1, issue.diagnostic.message))
  end
  local app = result.application
  if not app or result.detached ~= false then
    add('Local checker unavailable')
    if result.claim then add('Current hole · ' .. result.claim) end
    return
  end
  add('Local checker · ' .. (outcomes[app.kind] or 'Inconclusive'))
  if app.reason then add(app.reason) end
  for _, goal in ipairs(app.before or {}) do add('Before · ' .. goal.claim) end
  if app.kind == 'goals' then
    for _, goal in ipairs(app.after) do
      add('After' .. (goal.name and ' ?' .. goal.name or '') .. ' · ' .. goal.claim)
    end
  end
  if app.expected then add('Expected · ' .. app.expected) end
  if app.actual then add('Found · ' .. app.actual) end
end

function M.setup(buf, client)
  if vim.bo[buf].filetype ~= 'antt' then return end
  local previous, pending
  api.nvim_clear_autocmds({ group = group, buffer = buf })
  api.nvim_create_autocmd({ 'BufFilePost', 'BufWritePost', 'BufUnload', 'LspDetach' }, {
    group = group, buffer = buf, callback = function() previous, pending = nil, nil end,
  })
  api.nvim_buf_create_user_command(buf, 'RattleProofDiff', function(opts)
    if opts.args == '' then
      pending = nil
      previous = compare(buf, previous)
      return
    end
    if vim.lsp.get_clients({ bufnr = buf, id = client.id })[1] ~= client then
      return vim.notify('Sidefang · language server unavailable')
    end
    local win = api.nvim_get_current_win()
    local params = vim.lsp.util.make_position_params(win, client.offset_encoding)
    params.term, params.apply = opts.args, false
    local before, cursor = inputs(client), api.nvim_win_get_cursor(win)
    pending = params
    vim.notify('Sidefang · comparing a temporary proof candidate…')
    local sent = client:request('proofline/try', params, function(err, result)
      if pending ~= params then return end
      pending = nil
      if api.nvim_get_current_win() ~= win or api.nvim_get_current_buf() ~= buf
        or vim.lsp.get_clients({ bufnr = buf, id = client.id })[1] ~= client
        or not vim.deep_equal(inputs(client), before) or not vim.deep_equal(api.nvim_win_get_cursor(win), cursor) then
        return vim.notify('Sidefang · proof inputs changed, discarded comparison')
      end
      if err or not result or not result.range then
        return vim.notify('Sidefang · ' .. (err and err.message or result and result.status or 'Comparison unavailable'))
      end
      local ok, diff = pcall(overlay, result, params, client.offset_encoding)
      if not ok or not diff or result.edit or result.stale or result.proofState ~= 'preview'
        or type(result.revision) ~= 'number' or result.revision < 0 or result.revision % 1 ~= 0 then
        return vim.notify('Sidefang · refresh this hole with :RattleGoals!')
      end
      local lines = { ('%s:%d · candidate · revision %d · no theorem verdict'):format(
        vim.fs.basename(api.nvim_buf_get_name(buf)), params.position.line + 1, result.revision) }
      vim.list_extend(lines, diff)
      evidence(lines, result)
      show(lines)
    end, buf)
    if not sent then
      pending = nil
      vim.notify('Sidefang · comparison unavailable')
    end
  end, { force = true, nargs = '*', desc = 'Compare AnTT snapshots or inspect a temporary candidate' })
end

return M
