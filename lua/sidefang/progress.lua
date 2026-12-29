local api = vim.api
local M = {}
local enabled = require('sidefang.enabled')
local trial = api.nvim_create_namespace('sidefang.trial')
local operation = api.nvim_create_namespace('sidefang.operation')
local theorem = api.nvim_create_namespace('sidefang.theorem')
local locations, verified = {}, {}
-- The latest crate check asked from each buffer. Trials never write here.
local checks, asked = {}, 0
local latest = setmetatable({}, { __mode = 'k' })
local dependencies = setmetatable({}, { __mode = 'k' })
local active = { [trial] = {}, [theorem] = {} }

local function colors()
  for name, group in pairs({
    Pending = 'DiagnosticWarn', Generated = 'DiagnosticInfo',
    Remaining = 'DiagnosticError', Theorem = 'DiagnosticOk',
  }) do
    api.nvim_set_hl(0, 'Proofline' .. name, { default = true, link = group })
    api.nvim_set_hl(0, 'Sidefang' .. name, { default = true, link = 'Proofline' .. name })
  end
  -- Themes often draw Statement and Special in red, so headings avoid both.
  for name, group in pairs({
    Title = 'Title', Link = 'Identifier', Muted = 'Comment',
    Warning = 'DiagnosticWarn', Problem = 'DiagnosticError',
  }) do
    api.nvim_set_hl(0, 'Sidefang' .. name, { default = true, link = group })
  end
  local normal = api.nvim_get_hl(0, { name = 'Normal', link = false })
  api.nvim_set_hl(0, 'SidefangHeading', { default = true, fg = normal.fg, ctermfg = normal.ctermfg })
  api.nvim_set_hl(0, 'SidefangClaim', { default = true, bold = true })
end
colors()
local group = api.nvim_create_augroup('SidefangProgress', { clear = true })
api.nvim_create_autocmd('ColorScheme', { group = group, callback = colors })

local function refresh(client, revision)
  require('sidefang.info').refresh_evidence(client, revision)
end

local function clear(ns, buf, finished)
  if ns == theorem then
    verified[buf] = nil
    local check = checks[buf]
    checks[buf] = nil
    if check and not finished then
      if check.state == 'checking' and check.revision then
        checks[buf] = { state = 'superseded', revision = check.revision, order = check.order, client = check.client }
      end
      refresh(check.client)
    end
  end
  if ns == trial then
    locations[buf] = nil
    if api.nvim_buf_is_loaded(buf) then api.nvim_buf_clear_namespace(buf, operation, 0, -1) end
  end
  active[ns][buf] = nil
  if api.nvim_buf_is_loaded(buf) then api.nvim_buf_clear_namespace(buf, ns, 0, -1) end
end

function M.clear(buf) clear(trial, buf) end

function M.invalidate(client)
  for buf in pairs(client.attached_buffers or {}) do
    clear(trial, buf)
    clear(theorem, buf)
  end
  refresh(client)
end

local function mark(ns, buf, first, last, kind)
  if not enabled('progress') then return end
  local count = api.nvim_buf_line_count(buf)
  for line = math.max(1, first), math.min(count, last) do
    api.nvim_buf_set_extmark(buf, ns, line - 1, 0, {
      sign_text = '▎', sign_hl_group = 'Sidefang' .. kind,
      priority = ns == trial and 8 or 7,
    })
  end
end

local function begin(ns, buf, client)
  clear(ns, buf)
  local tick = api.nvim_buf_get_changedtick(buf)
  local token = { client = client }
  active[ns][buf] = token
  return function()
    return active[ns][buf] == token and api.nvim_buf_is_loaded(buf)
      and api.nvim_buf_get_changedtick(buf) == tick
  end, token
end

function M.describe(step)
  if step.state == 'diagnostics' then return 'trial diagnostics', 'DiagnosticWarn' end
  if step.count == 0 then
    return step.state == 'remaining' and 'none reported with answers' or 'no matched goal', 'Comment'
  end
  return ('%d %s'):format(step.count, step.state),
    step.state == 'remaining' and 'SidefangRemaining' or 'SidefangGenerated'
end

local function highlight(buf, step)
  if not step or not enabled('progress') then return end
  local first, last = step.range.start, step.range['end']
  if last.line >= api.nvim_buf_line_count(buf) or first.line > last.line then return end
  local function byte(pos)
    local line = api.nvim_buf_get_lines(buf, pos.line, pos.line + 1, true)[1]
    return vim.str_byteindex(line, 'utf-16', pos.character, true)
  end
  local row = first.line
  local stop = last
  if step.kind == 'loop' and last.line > row then
    stop = { line = row, character = vim.str_utfindex(api.nvim_buf_get_lines(buf, row, row + 1, true)[1], 'utf-16') }
  end
  local label, color = M.describe(step)
  api.nvim_buf_set_extmark(buf, operation, row, byte(first), {
    end_row = stop.line, end_col = byte(stop), hl_group = 'Underlined', hl_mode = 'combine',
    virt_text = { { ('  %s · %s'):format(step.label, label), color } }, priority = 80,
  })
end

function M.start(buf, line, remaining, params, client)
  client = client or vim.lsp.get_clients({ bufnr = buf, name = 'rattle_lsp' })[1]
  local current = begin(trial, buf, client)
  local position = params or vim.lsp.util.make_position_params(0, 'utf-16')
  -- Cached trials usually finish before any processing sign is needed.
  vim.defer_fn(function()
    if not current() or not enabled('progress') then return end
    if not client then return end
    client:request('proofline/scope', position, function(_, range)
      if current() and range and range.first <= line and range.last >= line then
        mark(trial, buf, range.first, range.last, 'Pending')
      end
    end, buf)
  end, 150)
  return function(err, reply)
    if not current() then return end
    M.clear(buf)
    if err or not reply or not reply.lines then return end
    highlight(buf, reply.selectedStep)
    locations[buf] = { client = client, tick = api.nvim_buf_get_changedtick(buf), lines = reply.lines, scope = reply.scope }
    for _, n in ipairs(reply.lines) do
      mark(trial, buf, n, n, remaining and 'Remaining' or 'Generated')
    end
  end
end

function M.jump(buf, direction)
  local record = locations[buf]
  if not record or record.tick ~= api.nvim_buf_get_changedtick(buf) then
    return vim.notify('Sidefang · wait for :RattleGoals or :RattleGoals!')
  end
  local scope = record.scope
  local pos = vim.lsp.util.make_position_params(0, 'utf-16').position
  local function before(limit)
    return pos.line < limit.line or (pos.line == limit.line and pos.character < limit.character)
  end
  if not scope or before(scope.start) or not before(scope['end']) then
    return vim.notify('Sidefang · cached goals belong to another function')
  end
  local row = pos.line + 1
  local lines = record.lines
  for i = 1, #lines do
    local n = lines[direction == 1 and i or #lines - i + 1]
    if (n - row) * direction > 0 and n > scope.start.line and n <= scope['end'].line + 1 then
      vim.cmd("normal! m'")
      api.nvim_win_set_cursor(0, { n, 0 })
      vim.cmd('normal! ^zv')
      return
    end
  end
  vim.notify('Sidefang · no further goal lines in this function')
end

-- Only incoming replies can advance the workspace revision. A pinned tab may
-- render an older result many times after another tab has checked new inputs.
function M.observe(client, result)
  local revision = result and result.revision
  local previous = latest[client]
  if type(revision) ~= 'number' then return true end
  if previous and revision < previous then return false end
  latest[client] = revision
  local changed = previous ~= revision
  if result.dependencyRoots then
    dependencies[client] = vim.tbl_map(vim.uri_to_fname, result.dependencyRoots)
  elseif changed or result.detached then
    dependencies[client] = nil
  end
  for buf, receipt in pairs(verified) do
    if receipt.client == client.id and (receipt.revision < revision or result.detached
        or result.proofState == 'invalidated') then
      clear(theorem, buf)
      changed = true
    end
  end
  if changed then refresh(client, revision) end
  return true
end

-- The theorem check needs a crate root. Other files get an explanation.
function M.entry(client, buf)
  local root = client.config and client.config.root_dir
  local rel = root and vim.fs.relpath(root, api.nvim_buf_get_name(buf))
  return rel == 'src/main.rt' or rel == 'src/lib.rt'
end

-- What crate checks say about exactly these inputs. Requests from two buffers
-- can overlap. A check that could not run says nothing against a theorem that
-- another one established.
local weight = { checking = 3, verified = 2, rejected = 2 }
function M.crate(client, revision)
  local best
  for _, check in pairs(checks) do
    -- A direct request learns its revision from the reply.
    local matches = check.revision == revision or check.state == 'checking' and not check.revision
    if check.client.id == client.id and matches then
      local a, b = weight[check.state] or 1, best and (weight[best.state] or 1) or 0
      if a > b or a == b and check.order > best.order then best = check end
    end
  end
  return best
end

local function outcome(result)
  if result.detached == true then return 'detached' end
  if result.verified and result.proofState == 'crate' and result.detached == false
    and type(result.revision) == 'number' then return 'verified' end
  return result.rejected == true and 'rejected' or 'unavailable'
end

-- Two entry buffers may reach opposite conclusions about the same inputs. The
-- later request stands, and the other record is gone for good, with its sign.
local function settle(client, revision, order, state)
  local opposite = ({ verified = 'rejected', rejected = 'verified' })[state]
  for buf, check in pairs(checks) do
    if opposite and check.state == opposite and check.client.id == client.id and check.revision == revision then
      if check.order > order then return false end
      checks[buf], verified[buf] = nil, nil
      if api.nvim_buf_is_loaded(buf) then api.nvim_buf_clear_namespace(buf, theorem, 0, -1) end
    end
  end
  return true
end

-- A panel passes its revision and a callback. Without them this is the direct
-- command, which reports in a popup.
function M.verify(buf, client, revision, report)
  local current, token = begin(theorem, buf, client)
  local issued = revision or latest[client]
  asked = asked + 1
  local order = asked
  local function record(state, at, status)
    checks[buf] = { state = state, revision = at, status = status, order = order, client = client }
  end
  if revision or M.entry(client, buf) then record('checking', revision) end
  mark(theorem, buf, 1, api.nvim_buf_line_count(buf), 'Pending')
  refresh(client)
  local function finish(err, result)
    if not current() then
      if active[theorem][buf] == token then clear(theorem, buf) end
      return
    end
    clear(theorem, buf, true)
    if type(result) ~= 'table' then result = {} end
    local changed = result.stale or revision and result.revision and result.revision ~= revision
    local stale = changed or not err and not M.observe(client, result)
    local status = err and err.message or result.status or 'No theorem result'
    if stale then
      status = 'Sources changed, retry'
      local seen = latest[client]
      if not changed or seen and issued and seen > issued and (not result.revision or result.revision <= seen) then
        -- A newer trial is already visible. Only retire the pending check.
        refresh(client, seen)
      else
        M.invalidate(client)
        refresh(client, math.huge)
      end
    else
      local state = err and 'unavailable' or outcome(result)
      local at = result.revision or revision
      -- A request that never became a check leaves other evidence alone.
      if (revision or result.proofState) and settle(client, at, order, state) then
        record(state, at, status)
        if state == 'verified' then
          verified[buf] = { client = client.id, revision = at }
          mark(theorem, buf, 1, api.nvim_buf_line_count(buf), 'Theorem')
        end
      end
      refresh(client)
    end
    if report then report(stale) end
    if not report and api.nvim_get_current_buf() == buf then
      vim.lsp.util.open_floating_preview(vim.split(status, '\n'), 'rattle', { border = 'rounded' })
    end
  end
  -- A proof panel can request verification while another buffer has pending edits.
  local request = { textDocument = { uri = vim.uri_from_bufnr(buf) }, revision = revision }
  if not client:request('proofline/verify', request, finish) then
    finish({ message = 'Could not request Rattle verification' })
  end
end

-- Use the same input boundary for editor links, pending work and receipts.
-- Before the first strict reply there may be dependencies anywhere in the workspace.
function M.on_input_change(augroup, handler)
  api.nvim_create_autocmd({ 'TextChanged', 'TextChangedI', 'TextChangedP', 'BufWritePost',
    'BufFilePre', 'BufFilePost', 'BufUnload', 'LspDetach' }, { group = augroup, callback = function(event)
    local buf = event.buf
    if not api.nvim_buf_is_valid(buf) then return end
    local ft = vim.bo[buf].filetype
    local path = api.nvim_buf_get_name(buf)
    local name = vim.fs.basename(path)
    if ft ~= 'rattle' and ft ~= 'antt' and name ~= 'BUILD' and name ~= 'BUILD.bazel'
      and not path:match('%.rt$') and not path:match('%.antt$') then return end
    local real
    local function inside(root)
      if not root or root == '' then return false end
      if vim.fs.relpath(root, path) then return true end
      real = real or vim.uv.fs_realpath(path) or vim.fn.resolve(path)
      return vim.fs.relpath(root, real) ~= nil
    end
    handler(function(ref)
      local client = ref.client
      if not client then return ref.buf == buf end
      if event.event == 'LspDetach' and event.data and event.data.client_id ~= client.id then return false end
      if ref.buf == buf or client.attached_buffers and client.attached_buffers[buf] then return true end
      -- Naming an unattached, clean buffer on first open changes no project input.
      if path == '' or event.event == 'BufFilePost' and not vim.bo[buf].modified then return false end
      local root = client.config and client.config.root_dir
      if inside(root) then return true end
      local dirs = dependencies[client]
      if not dirs then
        local workspace = vim.env.SIDEFANG_WORKSPACE or vim.env.PROOFLINE_WORKSPACE
        return workspace and root and vim.fs.relpath(workspace, root) and inside(workspace)
      end
      for _, dir in ipairs(dirs) do if inside(dir) then return true end end
      return false
    end, event)
  end })
end

M.on_input_change(group, function(affected)
  for ns, records in pairs({ [trial] = locations, [theorem] = checks }) do
    for _, entries in ipairs({ active[ns], records }) do
      for buf, entry in pairs(entries) do
        if affected({ buf = buf, client = entry.client }) then clear(ns, buf) end
      end
    end
  end
end)
return M
