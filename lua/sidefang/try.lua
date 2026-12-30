local api = vim.api
local active, history = {}, {}
local diff = api.nvim_create_namespace('sidefang.candidate')
local M = {}

api.nvim_create_autocmd({ 'LspDetach', 'BufWipeout', 'BufFilePost' }, {
  group = api.nvim_create_augroup('SidefangTry', { clear = true }),
  callback = function(event)
    for _, records in ipairs({ active, history }) do
      local record = records[event.buf]
      if record and (event.event ~= 'LspDetach' or event.data.client_id == record.client_id) then
        records[event.buf] = nil
      end
    end
  end,
})

local inputs = require('sidefang.inputs')

local function hole(buf, range, position, encoding)
  local first, last = range.start, range['end']
  if first.line ~= position.line or last.line ~= position.line
    or position.character < first.character or position.character >= last.character then return end
  local text = api.nvim_buf_get_lines(buf, first.line, first.line + 1, true)[1]
  local start = vim.str_byteindex(text, encoding, first.character, true)
  local stop = vim.str_byteindex(text, encoding, last.character, true)
  if text:sub(start + 1, start + 1) == '?' and vim.str_utfindex(text, encoding, start) == first.character
    and vim.str_utfindex(text, encoding, stop) == last.character then
    return text:sub(start + 1, stop)
  end
end

local outcomes = {
  atCandidate = 'Diagnostic here', otherHoles = 'Only other holes reported', inconclusive = 'Inconclusive',
}

-- Keep one editable term and compact descriptions. Never store an authorized edit.
local function compare(buf, client_id, tick, params, result, stamps, lines)
  local key = { uri = params.textDocument.uri, tick = tick, range = result.range, revision = result.revision, stamps = stamps }
  local previous = history[buf]
  local attempts = {}
  if previous and previous.client_id == client_id and vim.deep_equal(key, previous.key) then
    attempts = previous.attempts
    table.insert(lines, 'Earlier attempts · same hole · newest first')
    vim.list_extend(lines, attempts)
  end
  local label = outcomes[(result.evidence or {}).kind] or 'Inconclusive'
  if result.passed == true and result.detached == false then label = 'Temporary check passed' end
  if result.detached then label = 'Detached preview' end
  table.insert(attempts, 1, '  ' .. label .. ' · ' .. require('sidefang.focus').clip(params.term, 64))
  if #attempts > 3 then table.remove(attempts) end
  history[buf] = { client_id = client_id, key = key, attempts = attempts, term = params.term, original = result.original }
end

local function recall(buf, client, tick, params)
  local prior = history[buf]
  if not prior or prior.client_id ~= client.id or prior.key.uri ~= params.textDocument.uri
    or prior.key.tick ~= tick or not vim.deep_equal(prior.key.stamps, inputs(client)) then return end
  local ok, text = pcall(hole, buf, prior.key.range, params.position, client.offset_encoding)
  if ok and text == prior.original then return prior end
end

-- Both the one-term prompt and the proposal panel need the exact source range.
function M.matches(buf, encoding, params, result, previous)
  local range, edit = result.range, result.edit
  local ok, original = pcall(hole, buf, range, params.position, encoding)
  return ok and original and original == result.original and not result.stale and result.proofState == 'preview'
    and type(result.revision) == 'number' and result.revision >= 0 and result.revision % 1 == 0
    and (not params.revision or params.revision == result.revision)
    and (not previous or vim.deep_equal(previous, range))
    and (not edit or (params.apply and result.passed == true
      and vim.deep_equal(edit.range, range) and edit.newText == params.term))
end

local function review(buf, client, tick, params, result, stamps, prior)
  local edit = result.edit
  local range = result.range
  local lines = vim.split(result.status, '\n')
  if not range and not edit then
    history[buf] = nil
    return vim.lsp.util.open_floating_preview(lines, 'plaintext', { border = 'rounded' })
  end
  local original = result.original
  if not M.matches(buf, client.offset_encoding, params, result, prior and prior.key.range) then
    history[buf] = nil
    return vim.notify('Sidefang · candidate no longer matches this hole, refresh with :RattleGoals!')
  end
  local action = 'Buffer unchanged · no verification update'
  local apply = edit and result.detached == false and vim.bo[buf].modifiable and not vim.bo[buf].readonly
  if result.detached or (edit and result.detached ~= false) then
    action = 'Preview only · attached crate required to apply'
  elseif apply then
    action = 'Applied in this buffer · unsaved · verify the edited crate separately'
  elseif edit then
    action = 'Preview only · buffer is read-only'
  elseif result.passed == true and result.detached == false then
    action = params.apply and 'Preview only · edit not authorized' or 'Preview only · use :RattleTry! to check and apply'
  end
  table.insert(lines, 2, action)
  if result.claim then table.insert(lines, 3, '⊢ ' .. result.claim) end
  table.insert(lines, ('Replacement · line %d · revision %d · temporary check only'):format(
    range.start.line + 1, result.revision))
  local row = #lines
  table.insert(lines, '- ' .. original)
  table.insert(lines, '+ ' .. params.term)
  compare(buf, client.id, tick, params, result, stamps, lines)
  if apply then
    history[buf] = nil
    vim.lsp.util.apply_text_edits({ edit }, buf, client.offset_encoding)
  end
  local preview = vim.lsp.util.open_floating_preview(lines, 'plaintext', {
    border = 'rounded', title = ' Sidefang · candidate review ', max_width = 96, max_height = 22,
  })
  if preview then
    api.nvim_buf_set_extmark(preview, diff, row, 0, { line_hl_group = 'Removed' })
    api.nvim_buf_set_extmark(preview, diff, row + 1, 0, { line_hl_group = 'Added' })
  end
end

local function suggestion(item)
  local missing = item.missing or 0
  local hint = missing > 0 and ('  ·  fill %d'):format(missing) or ''
  local parts = { item.application .. hint }
  if item.signature and item.arguments and #item.arguments > 0 then
    for _, arg in ipairs(item.arguments) do
      local name = arg.name and (' (' .. arg.name .. ')') or ''
      parts[#parts + 1] = ('arg %d%s %s'):format(arg.index, name, arg.reason)
    end
    local file = vim.fs.basename(vim.uri_to_fname(item.uri))
    parts[#parts + 1] = ('Source line %d · %s'):format(item.range.start.line + 1, file)
    parts[#parts + 1] = item.signature
  else
    parts[#parts + 1] = item.detail
  end
  return (table.concat(parts, '  ·  '):gsub('[\r\n]', ' '))
end

function M.run(buf, opts)
  local client = vim.lsp.get_clients({ bufnr = buf, name = 'rattle_lsp' })[1]
  if not client then return vim.notify('Sidefang · waiting for the language server') end
  local win, tick = api.nvim_get_current_win(), api.nvim_buf_get_changedtick(buf)
  local params = vim.lsp.util.make_position_params(win, client.offset_encoding)
  local cursor = api.nvim_win_get_cursor(win)
  local function current()
    return api.nvim_get_current_win() == win and api.nvim_get_current_buf() == buf
      and vim.uri_from_bufnr(buf) == params.textDocument.uri
      and vim.lsp.get_clients({ bufnr = buf, id = client.id })[1] ~= nil
      and api.nvim_buf_get_changedtick(buf) == tick and vim.deep_equal(api.nvim_win_get_cursor(win), cursor)
  end
  local prior
  local function check(term)
    if not term or term == '' or not current() then return end
    if active[buf] then return vim.notify('Sidefang · a candidate is already being checked') end
    if prior then
      if recall(buf, client, tick, params) ~= prior then
        return vim.notify('Sidefang · inputs changed, reopen the candidate prompt')
      end
      params.revision = prior.key.revision
    end
    local request = { client_id = client.id }
    active[buf] = request
    local before = inputs(client)
    params.term, params.apply = term, opts.bang == true
    vim.notify('Sidefang · checking a temporary proof candidate…')
    local sent = client:request('proofline/try', params, function(err, result)
      if active[buf] ~= request then return end
      active[buf] = nil
      if not current() or not vim.deep_equal(inputs(client), before) then
        return vim.notify('Sidefang · cursor or buffer changed, discarded candidate')
      end
      if err or not result then
        return vim.notify('Sidefang · ' .. (err and err.message or 'Candidate check cancelled'))
      end
      review(buf, client, tick, params, result, before, prior)
    end)
    if not sent and active[buf] == request then
      active[buf] = nil
      vim.notify('Sidefang · could not request a candidate check')
    end
  end
  if opts.suggest then
    if active[buf] then return vim.notify('Sidefang · a candidate is already being checked') end
    local request = { client_id = client.id }
    active[buf] = request
    local sources = inputs(client)
    local function unchanged() return current() and vim.deep_equal(sources, inputs(client)) end
    local sent = client:request('proofline/suggestions', params, function(err, reply)
      if active[buf] ~= request then return end
      active[buf] = nil
      if not unchanged() then return end
      if not err and reply and reply.items and opts.inspect then
        local declarations = vim.tbl_filter(function(item) return item.uri and item.range end, reply.items)
        vim.list_extend(declarations, reply.inspect or {})
        if #declarations == 0 then return vim.notify('Sidefang · no source declarations') end
        return vim.ui.select(declarations, {
          prompt = 'AnTT · inspect declaration · unchecked',
          format_item = function(item) return item.label .. '  ·  ' .. item.detail end,
        }, function(item)
          if item and unchanged() then vim.lsp.util.show_document(item, client.offset_encoding, { focus = true }) end
        end)
      end
      if err or not reply or not reply.items or #reply.items == 0 then
        return vim.notify('Sidefang · ' .. (err and err.message or reply and reply.status or 'No local candidates'))
      end
      params.revision = reply.revision
      local choices = {}
      for _, item in ipairs(reply.items) do
        choices[#choices + 1] = item
        for _, kind in ipairs({ 'arithmetic', 'composition' }) do
          local trial = item[kind .. 'Trial']
          if type(trial) == 'string' then
            choices[#choices + 1] = { application = trial, detail = kind .. ' trial · unchecked' }
          end
        end
      end
      vim.ui.select(choices, {
        prompt = 'AnTT · source candidates · unchecked',
        format_item = suggestion,
      }, function(item)
        if not item or not unchanged() then return end
        vim.ui.input({ prompt = 'Edit and preview AnTT term: ', default = item.application }, function(term)
          if term and not unchanged() then return vim.notify('Sidefang · inputs changed, reopen :RattleSuggest') end
          check(term)
        end)
      end)
    end)
    if not sent and active[buf] == request then
      active[buf] = nil
      vim.notify('Sidefang · could not request local candidates')
    end
    return
  end
  if opts.args ~= '' then return check(opts.args) end
  prior = recall(buf, client, tick, params)
  local prompt = opts.bang and 'Check and apply AnTT term: ' or 'Preview AnTT term: '
  vim.ui.input({ prompt = prompt, default = prior and prior.term }, check)
end

return M
