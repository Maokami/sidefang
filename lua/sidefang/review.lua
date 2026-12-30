local api, uv = vim.api, vim.uv
local inputs = require('sidefang.inputs')
local trial = require('sidefang.try')
local clip = require('sidefang.focus').clip
local marks = api.nvim_create_namespace('sidefang.review')
local M = {}

-- Treat the proposal file as data. Only the active server can supply evidence.
local function read(path)
  local stat = uv.fs_lstat(path)
  if not stat or stat.type ~= 'file' or stat.size > 256 * 1024 then return end
  local fd = uv.fs_open(path, uv.constants.O_RDONLY + uv.constants.O_NONBLOCK, 0)
  if not fd then return end
  local file = uv.fs_fstat(fd)
  local data = file and file.type == 'file' and file.dev == stat.dev and file.ino == stat.ino
    and uv.fs_read(fd, stat.size + 1, 0)
  uv.fs_close(fd)
  if data and #data == stat.size then return data end
end

local function proposals(data)
  local rows = vim.json.decode(data)
  if type(rows) ~= 'table' or not vim.islist(rows) or #rows < 1 or #rows > 8 then return end
  local seen = {}
  for _, row in ipairs(rows) do
    if type(row) ~= 'table' or vim.tbl_count(row) ~= 2 or type(row.id) ~= 'string' or seen[row.id]
      or #row.id > 64 or not row.id:match('^[a-zA-Z0-9_.-]+$') or type(row.term) ~= 'string'
      or not row.term:find('%S') or row.term:find('%z') or vim.str_utfindex(row.term, 'utf-16') > 8192 then return end
    local points = vim.fn.str2list(row.term, 1)
    for _, n in ipairs(points) do
      if n > 0x10ffff or n >= 0xd800 and n <= 0xdfff then return end
    end
    if vim.fn.list2str(points, 1) ~= row.term then return end
    seen[row.id] = true
    row.term = row.term:gsub('\r\n', '\n')
  end
  return rows
end

local labels = { passed = 'Temporary pass', rejected = 'Rejected here', inconclusive = 'Inconclusive' }
local colors = { passed = 'DiagnosticOk', rejected = 'DiagnosticError', inconclusive = 'DiagnosticWarn' }

local function draw(view)
  local lines, highlights = {}, {}
  local function add(text, hl)
    lines[#lines + 1] = text
    if hl then highlights[#lines] = hl end
  end
  add('Sidefang · Proof Review', 'Title')
  add(view.where .. (view.revision and ' · revision ' .. view.revision or ''), 'Comment')
  add('⊢ ' .. (view.claim or (view.revision and 'Claim unavailable' or 'Waiting for the reported goal')), 'Special')
  add('')
  local selected = view.rows[view.selected]
  for i, row in ipairs(view.rows) do
    local label = labels[row.outcome] or (view.checking == i and 'Checking…' or 'Waiting')
    if view.applying == i then label = 'Rechecking…' end
    add(('%s %-14s  %s'):format(i == view.selected and '▸' or ' ', row.id, label), colors[row.outcome])
  end
  add('')
  add('Saved verification · not checked by review', 'Comment')
  add('j/k select   a check and apply   q close', 'Title')
  add('')
  add('Replacement · ' .. selected.id, 'Title')
  if view.original then add('- ' .. view.original, 'Removed') end
  for _, line in ipairs(vim.split(selected.term, '\n', { plain = true })) do add('+ ' .. line, 'Added') end
  if selected.detail then
    add('')
    add(selected.detail, 'Comment')
  end
  vim.bo[view.buf].modifiable = true
  api.nvim_buf_set_lines(view.buf, 0, -1, true, lines)
  vim.bo[view.buf].modifiable = false
  api.nvim_buf_clear_namespace(view.buf, marks, 0, -1)
  for line, hl in pairs(highlights) do
    api.nvim_buf_set_extmark(view.buf, marks, line - 1, 0, { line_hl_group = hl })
  end
  api.nvim_win_set_cursor(view.win, { 4 + view.selected, 0 })
end

local function open(buf, client, path)
  path = vim.fn.fnamemodify(path, ':p')
  local data = read(path)
  local ok, rows = pcall(proposals, data)
  if not ok or not rows then
    return vim.notify('Sidefang · expected a regular JSON file up to 256 KiB with 1–8 distinct {id, term} proposals')
  end
  local source, tick = api.nvim_get_current_win(), api.nvim_buf_get_changedtick(buf)
  local cursor, stamps = api.nvim_win_get_cursor(source), inputs(client)
  local origin = vim.lsp.util.make_position_params(source, client.offset_encoding)
  local view = { buf = api.nvim_create_buf(false, true), selected = 1, rows = rows,
    where = ('%s:%d'):format(vim.fs.basename(api.nvim_buf_get_name(buf)), cursor[1]) }
  local wide = vim.o.columns >= 108
  view.win = api.nvim_open_win(view.buf, true, wide and { split = 'right', width = 55 }
    or { split = 'below', height = math.min(22, math.floor(vim.o.lines * 0.6)) })
  vim.bo[view.buf].bufhidden = 'wipe'
  vim.bo[view.buf].modeline = false
  vim.bo[view.buf].filetype = 'sidefang-review'
  vim.wo[view.win].number, vim.wo[view.win].relativenumber = false, false
  vim.wo[view.win].wrap, vim.wo[view.win].linebreak = true, true
  vim.wo[view.win].signcolumn = 'no'
  local group = api.nvim_create_augroup('SidefangReview' .. view.buf, {})
  local closed, pending, confirming
  local function stop()
    if closed then return end
    closed = true
    api.nvim_del_augroup_by_id(group)
    if pending and pending.id then client:cancel_request(pending.id) end
  end
  local function owns()
    return api.nvim_win_is_valid(view.win) and api.nvim_win_get_buf(view.win) == view.buf
  end
  local function close(reason)
    stop()
    if owns() and not pcall(api.nvim_win_close, view.win, true) then api.nvim_buf_delete(view.buf, { force = true }) end
    if reason then vim.notify('Sidefang · ' .. reason) end
  end
  local function current()
    return not closed and owns() and api.nvim_win_is_valid(source) and api.nvim_win_get_buf(source) == buf
      and api.nvim_buf_get_changedtick(buf) == tick and vim.deep_equal(cursor, api.nvim_win_get_cursor(source))
      and origin.textDocument.uri == vim.uri_from_bufnr(buf)
      and vim.lsp.get_clients({ bufnr = buf, id = client.id })[1] == client
      and vim.deep_equal(stamps, inputs(client))
  end
  local stale = 'Proof inputs changed · refresh the hole with :RattleGoals!'
  local function invalidate()
    stop()
    vim.schedule(function() if owns() then close(stale) end end)
  end
  api.nvim_create_autocmd('WinClosed', { group = group, pattern = tostring(source), callback = invalidate })
  api.nvim_create_autocmd('BufWipeout', { group = group, buffer = view.buf, callback = stop })
  api.nvim_create_autocmd('WinClosed', { group = group, pattern = tostring(view.win), callback = stop })
  api.nvim_create_autocmd({ 'LspDetach', 'BufFilePost', 'BufUnload', 'TextChanged', 'TextChangedI', 'CursorMoved' }, {
    group = group, callback = function(e)
      if closed or (e.buf ~= buf and not stamps[e.buf]) then return end
      if e.event == 'LspDetach' and e.data.client_id ~= client.id then return end
      if e.event == 'LspDetach' or e.event == 'BufUnload' or not current() then invalidate() end
    end,
  })

  local function ready()
    if not current() then close(stale); return false end
    if data ~= read(path) then close('Proposals changed · reopen :RattleReview'); return false end
    return true
  end

  local function check(i, apply)
    if not ready() then return end
    local row = rows[i]
    local params = { textDocument = origin.textDocument, position = origin.position,
      term = row.term, review = true, apply = apply, revision = view.revision }
    local request = {}
    pending = request
    view.checking, view.applying = i, apply and i or nil
    draw(view)
    local sent, id = client:request('proofline/try', params, function(err, reply)
      if closed or pending ~= request then return end
      pending = nil
      if not ready() then return end
      if err or not reply or not reply.range then
        return close(err and err.message or reply and reply.status or 'Candidate check cancelled')
      end
      if not trial.matches(buf, client.offset_encoding, params, reply, view.range)
        or not labels[reply.outcome] or (reply.outcome == 'passed' and (reply.detached ~= false or reply.passed ~= true))
        or (view.revision and reply.claim ~= view.claim) then return close(stale) end
      if apply then
        if reply.outcome ~= 'passed' or not reply.edit or not vim.bo[buf].modifiable or vim.bo[buf].readonly
          or api.nvim_get_current_win() ~= view.win or view.selected ~= i then
          return close('Edit not authorized · buffer unchanged')
        end
        stop()
        vim.lsp.util.apply_text_edits({ reply.edit }, buf, client.offset_encoding)
        return close('Applied ' .. row.id .. ' in this buffer · save and verify separately')
      end
      view.range, view.revision = reply.range, reply.revision
      view.original, view.claim = reply.original, reply.claim
      row.outcome = reply.outcome
      local evidence = reply.evidence or {}
      local issue = evidence.kind == 'atCandidate' and evidence.issues and evidence.issues[1]
      local reason = issue and issue.diagnostic and issue.diagnostic.message or reply.status
      if reason then row.detail = clip(reason:gsub('%c', ' '), 350) end
      if i < #rows then return check(i + 1, false) end
      draw(view)
    end)
    request.id = id
    if not sent and pending == request then close('Could not request a proof check') end
  end

  local function map(key, action, desc)
    vim.keymap.set('n', key, action, { buffer = view.buf, desc = 'Sidefang · ' .. desc })
  end
  for key, delta in pairs({ j = 1, k = -1, [']c'] = 1, ['[c'] = -1 }) do
    map(key, function()
      if not ready() then return end
      if confirming or view.applying then return end
      view.selected = (view.selected - 1 + delta) % #rows + 1
      draw(view)
    end, 'Select proposal')
  end
  map('q', function() close() end, 'Cancel review')
  map('a', function()
    if not ready() then return end
    if pending or confirming then return vim.notify('Sidefang · wait for the comparison') end
    local i = view.selected
    if rows[i].outcome ~= 'passed' then return vim.notify('Sidefang · select a temporary pass') end
    confirming = true
    vim.ui.select({ 'Cancel', 'Check and apply' }, {
      prompt = ('Recheck %s and replace %s in this buffer?'):format(rows[i].id, view.original),
    }, function(choice)
      confirming = false
      if closed or choice ~= 'Check and apply' or api.nvim_get_current_win() ~= view.win then return end
      check(i, true)
    end)
  end, 'Check and apply selected proposal')
  check(1, false)
end

function M.run(buf, path)
  local client = vim.lsp.get_clients({ bufnr = buf, name = 'rattle_lsp' })[1]
  if not client then return vim.notify('Sidefang · waiting for the language server') end
  if path then return open(buf, client, path) end
  local source, cursor, stamps = api.nvim_get_current_win(), api.nvim_win_get_cursor(0), inputs(client)
  vim.ui.input({ prompt = 'Sidefang · proposals JSON: ', completion = 'file' }, function(file)
    if file and file ~= '' and api.nvim_get_current_win() == source and api.nvim_get_current_buf() == buf
      and vim.deep_equal(cursor, api.nvim_win_get_cursor(source)) and vim.deep_equal(stamps, inputs(client))
      and vim.lsp.get_clients({ bufnr = buf, id = client.id })[1] == client then open(buf, client, file) end
  end)
end

return M
