local api, uv = vim.api, vim.uv
local inputs = require('sidefang.inputs')
local trial = require('sidefang.try')
local clip = require('sidefang.focus').clip
local draw = require('sidefang.review_text')
local schema = 'sidefang.review.v1'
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

local function disk_stamp(buf)
  local st = uv.fs_lstat(api.nvim_buf_get_name(buf))
  if st then return { st.type, st.dev, st.ino, st.size, st.mtime, st.ctime } end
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

local function open(buf, client, path)
  path = vim.fn.fnamemodify(path, ':p')
  local data = read(path)
  local ok, rows = pcall(proposals, data)
  if not ok or not rows then
    return vim.notify('Sidefang · expected a regular JSON file up to 256 KiB with 1–8 distinct {id, term} proposals')
  end
  local source, tick = api.nvim_get_current_win(), api.nvim_buf_get_changedtick(buf)
  local proof_disk = disk_stamp(buf)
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
  local function track(operation)
    local start = uv.hrtime()
    pending = operation
    local function update()
      if not owns() or closed then return end
      if pending == operation then
        vim.wo[view.win].winbar = (' Sidefang · waiting %.0f s   q cancel'):format((uv.hrtime() - start) / 1e9)
        vim.defer_fn(update, 1000)
      elseif not pending then vim.wo[view.win].winbar = '' end
    end
    vim.defer_fn(update, 1000)
  end
  local function close(reason)
    stop()
    if owns() and not pcall(api.nvim_win_close, view.win, true) then api.nvim_buf_delete(view.buf, { force = true }) end
    if reason then vim.notify('Sidefang · ' .. reason) end
  end
  local function current()
    return not closed and owns() and api.nvim_win_is_valid(source) and api.nvim_win_get_buf(source) == buf
      and api.nvim_buf_get_changedtick(buf) == tick and (view.applied or vim.deep_equal(cursor, api.nvim_win_get_cursor(source)))
      and vim.deep_equal(proof_disk, disk_stamp(buf))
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
    if not view.applied and data ~= read(path) then close('Proposals changed · reopen :RattleReview'); return false end
    return true
  end

  local function check(i, apply)
    if not ready() then return end
    local row = rows[i]
    local params = { textDocument = origin.textDocument, position = origin.position,
      term = row.term, review = true, proposal = row.id, apply = apply, revision = view.revision }
    local request = {}
    track(request)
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
      local state = reply.review
      if not state or state.schema ~= schema or state.selected.id ~= row.id
        or state.scope.revision ~= reply.revision or state.scope.hole ~= reply.original
        or not vim.deep_equal(state.scope.range, reply.range) or state.outcome ~= reply.outcome
        or (view.context and not vim.deep_equal(state.scope, view.context.scope)) then return close(stale) end
      if apply then
        if reply.outcome ~= 'passed' or not reply.edit or not vim.bo[buf].modifiable or vim.bo[buf].readonly
          or api.nvim_get_current_win() ~= view.win or view.selected ~= i
          or not vim.deep_equal(row.review.selected, state.selected)
          or not vim.deep_equal(row.review.expected, state.expected) then
          return close('Edit not authorized · buffer unchanged')
        end
        vim.lsp.util.apply_text_edits({ reply.edit }, buf, client.offset_encoding)
        if not state.expected then return close('Applied in this buffer · save and verify separately') end
        tick, stamps = api.nvim_buf_get_changedtick(buf), inputs(client)
        view.appliedText = {}
        for other in pairs(stamps) do
          if vim.bo[other].modified then
            view.appliedText[other] = api.nvim_buf_get_lines(other, 0, -1, true)
          end
        end
        view.applied = { selected = state.selected, scope = state.scope, expected = state.expected }
        view.context, view.rows, view.goal, view.diff, view.applying = nil, nil, nil, nil, nil
        rows, data = nil, nil
        view.status = 'Unsaved · :write in the source, then v here'
        draw(view)
        api.nvim_set_current_win(source)
        return vim.notify('Sidefang · applied ' .. row.id .. ' in this buffer · save and verify in Proof Review')
      end
      view.range, view.revision = reply.range, reply.revision
      view.original, view.claim = reply.original, reply.claim
      row.outcome, row.review, view.context = reply.outcome, state, state
      local evidence = reply.evidence or {}
      local issue = evidence.kind == 'atCandidate' and evidence.issues and evidence.issues[1]
      local reason = reply.status
      if reply.application and reply.detached == false and reply.outcome ~= 'passed' then
        if reason then reason = reason:match('^[^\n]*') end
        row.observation = {}
        require('sidefang.application')(reply.application, function(line)
          table.insert(row.observation, clip(line:gsub('%c', ' '), 400))
        end)
      end
      reason = issue and issue.diagnostic and issue.diagnostic.message or reason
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
      if confirming or view.applying or view.applied then return end
      view.selected = (view.selected - 1 + delta) % #rows + 1
      draw(view)
    end, 'Select proposal')
  end
  map('q', function() close() end, 'Cancel review')
  map('a', function()
    if view.applied then return end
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
  local function request(method, params, message, done)
    if pending or confirming or not ready() then return end
    local operation = {}
    track(operation)
    view.message = message
    draw(view)
    local sent, id = client:request(method, params, function(err, reply)
      if closed or pending ~= operation then return end
      pending, view.message = nil, nil
      if not ready() then return end
      if err or not reply or reply.stale or reply.status == 'stale' then
        return close(err and err.message or 'Saved inputs changed or unavailable · refresh review')
      end
      done(reply)
      if not closed then draw(view) end
    end)
    operation.id = id
    if not sent and pending == operation then close('Review request unavailable') end
  end
  map('g', function()
    if view.applied or not view.context then return end
    local scope = view.context.scope
    request('proofline/goals', { textDocument = origin.textDocument, position = origin.position,
      revision = view.revision }, 'Loading generated context…', function(result)
      if result.revision ~= view.revision then return close(stale) end
      view.goal = nil
      if result.proofState == 'generated' and result.detached == false then
        for _, goal in ipairs(result.goals or {}) do
          if goal.name == scope.field and goal.proof and goal.proof.uri == origin.textDocument.uri then
            if view.goal then view.goal = nil; break end
            view.goal = goal
          end
        end
      end
      if view.goal then view.focus = 'goal' end
      if not view.goal then view.message = 'No unique generated context for this answer' end
    end)
  end, 'Load generated context')
  map('b', function()
    if pending or confirming or not ready() then return end
    vim.ui.input({ prompt = 'Compare saved files with base crate: ', completion = 'dir' }, function(base)
      if not base or base == '' or closed then return end
      request('sidefang/review', { textDocument = origin.textDocument, action = 'compare',
        base = vim.fn.fnamemodify(base, ':p') }, 'Comparing saved sources…', function(result)
        if result.schema ~= schema then return close(stale) end
        if view.applied and (result.head ~= view.applied.expected.sources
          or result.toolchain ~= view.applied.expected.toolchain) then
          view.receipt, view.status = nil, 'Saved inputs differ or are unknown · no current verdict'
        end
        view.diff, view.focus = result, 'base'
      end)
    end)
  end, 'Compare saved contracts')
  local function verify(replay)
    if pending or not view.applied or not ready() then return end
    for other in pairs(stamps) do
      if vim.bo[other].modified then return vim.notify('Sidefang · save the open proof inputs first') end
    end
    if replay and not view.receipt then return vim.notify('Sidefang · verify the saved crate first') end
    local previous = replay and view.receipt or nil
    view.status, view.receipt = 'No current verdict', nil
    request('sidefang/review', { textDocument = origin.textDocument,
      action = replay and 'replay' or 'verify', expected = view.applied.expected, previous = previous },
      replay and 'Replaying saved proof…' or 'Checking saved crate…', function(reply)
      if reply.schema ~= schema then return close(stale) end
      if not reply.verified then
        view.status = 'No saved verification · ' .. (reply.message or reply.status)
        return
      end
      local result = reply.result
      if not result or result.verified ~= true or result.proofState ~= 'crate' or result.scope ~= 'crate'
        or result.dependencies ~= 'contracts' or result.status ~= 'verified' or result.replayed ~= replay
        or not vim.deep_equal(result.receipt, view.applied.expected) then return close(stale) end
      view.receipt = result
      view.status = replay and 'Replayed · fresh verification passed' or 'Verified · saved crate'
    end)
  end
  map('v', function() verify(false) end, 'Verify saved review')
  map('r', function() verify(true) end, 'Replay saved verification')
  api.nvim_create_autocmd('BufWritePost', { group = group, callback = function(e)
    if not view.applied or not stamps[e.buf] then return end
    -- A successful :write advances changedtick even without a text edit.
    local written = api.nvim_buf_get_changedtick(e.buf)
    if written ~= stamps[e.buf][2] and not vim.deep_equal(view.appliedText[e.buf],
      api.nvim_buf_get_lines(e.buf, 0, -1, true)) then return invalidate() end
    if e.buf == buf then tick, proof_disk = written, disk_stamp(buf) end
    stamps[e.buf][2] = written
    if current() then
      local status = 'Saved · press v to verify'
      for other in pairs(stamps) do
        if vim.bo[other].modified then status = 'Unsaved · save all proof inputs first' end
      end
      view.status, view.receipt, view.diff = status, nil, nil
      draw(view)
    end
  end })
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
