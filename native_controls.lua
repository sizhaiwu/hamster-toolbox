-- Hamster Toolbox native media controls. MIT; no third-party controller code.
local assdraw = require 'mp.assdraw'
local overlay = mp.create_osd_overlay('ass-events')
local boxes, dragging, pressed = {}, nil, nil
local w, h, dpi, bar, extra = 0, 0, 1, 48, false
local volume_until, volume_open = 0, false
local accent = 'FFBD55'
local white = 'FFFFFF'
local top_until, bottom_until = 0, 0
local top_visible, bottom_visible = false, false
local force_visible = false
local mouse_inside = false
local last_layout
local pending_seek, pending_until = nil, 0
local draw
local tick

local options = {language = 'zh-CN', mode = 'full', area = 0}
require('mp.options').read_options(options, 'hamster', function() if draw then draw() end end)
local function fit_video_area()
    if options.area <= 0 then return end
    local track = mp.get_property_native('current-tracks/video')
    if not track or track.image or track.albumart then return end
    local width, height, par = track['demux-w'], track['demux-h'], track['demux-par'] or 1
    if not width or not height or width <= 0 or height <= 0 then return end
    local ratio = width * (par > 0 and par or 1) / height
    -- A square fit with the calculated long edge works for either rotation.
    -- mpv still applies its 90% screen cap and preserves the display aspect.
    local edge = math.floor(math.sqrt(options.area * math.max(ratio, 1/ratio)) + 0.5)
    if edge > 0 and edge <= 65535 then
        mp.set_property('autofit', string.format('%dx%d', edge, edge))
    end
end
local languages = {['zh-CN']=1, en=2, ['zh-TW']=3, ja=4, ko=5, de=6, fr=7, es=8}
local messages = {
    player = {'仓鼠播放器','Hamster Player','倉鼠播放器','Hamster プレーヤー','Hamster 플레이어','Hamster Player','Lecteur Hamster','Reproductor Hamster'},
    zoom_out = {'缩小','Zoom out','縮小','縮小','축소','Verkleinern','Zoom −','Alejar'},
    zoom_in = {'放大','Zoom in','放大','拡大','확대','Vergrößern','Zoom +','Acercar'},
    reset = {'复位','Reset','重設','リセット','초기화','Zurücksetzen','Réinitialiser','Restablecer'},
    rotate = {'旋转','Rotate','旋轉','回転','회전','Drehen','Pivoter','Girar'},
    seekable = {'AB 重复仅用于可定位的视频','A–B repeat requires a seekable video','AB 重複僅適用於可跳轉的影片','AB リピートにはシーク可能な動画が必要です','탐색 가능한 동영상에서만 AB 반복을 사용할 수 있습니다','A–B-Wiederholung erfordert ein spulbares Video','La boucle A–B nécessite une vidéo avec avance et retour','El bucle A–B requiere un vídeo que permita avanzar y retroceder'},
    cleared = {'已取消 AB 重复','A–B repeat off','已取消 AB 重複','AB リピートを解除しました','AB 반복 해제됨','A–B-Wiederholung aus','Boucle A–B désactivée','Bucle A–B desactivado'},
    eof = {'请先跳转到视频结束前','Seek to a point before the end first','請先跳轉到影片結束前','動画の終了前に移動してください','먼저 동영상 끝부분 이전으로 이동하세요','Zuerst vor das Videoende springen','Revenez avant la fin de la vidéo','Retroceda antes del final del vídeo'},
    start = {'A 点：','A: ','A 點：','A 点：','A 지점: ','A: ','A : ','A: '},
    finish = {'B 点：','B: ','B 點：','B 点：','B 지점: ','B: ','B : ','B: '},
    set_a = {'请先按 Ctrl+1 设置 A 点','Press Ctrl+1 to set A first','請先按 Ctrl+1 設定 A 點','先に Ctrl+1 で A 点を設定してください','먼저 Ctrl+1을 눌러 A 지점을 설정하세요','Zuerst A mit Ctrl+1 setzen','Définissez d’abord A avec Ctrl+1','Primero marque A con Ctrl+1'},
    order = {'B 点必须晚于 A 点','B must be after A','B 點必須在 A 點之後','B 点は A 点より後に設定してください','B 지점은 A 지점보다 뒤에 있어야 합니다','B muss nach A liegen','B doit se situer après A','B debe estar después de A'},
    active = {'AB 重复播放中 · Ctrl+3 取消','A–B repeat · Ctrl+3 to stop','AB 重複播放中 · Ctrl+3 取消','AB リピート中 · Ctrl+3 で解除','AB 반복 중 · Ctrl+3으로 해제','A–B-Wiederholung · Ctrl+3 zum Beenden','Boucle A–B · Ctrl+3 pour arrêter','Bucle A–B · Ctrl+3 para detener'},
}
local function tr(key)
    return messages[key][languages[options.language] or 1]
end

local function clamp(v, lo, hi) return math.max(lo, math.min(hi, v)) end
local function number(name, fallback) return mp.get_property_number(name, fallback or 0) end
local function pointer()
    local x, y = mp.get_mouse_pos()
    x, y = (x or -1000) / dpi, (y or -1000) / dpi
    return x, y, mouse_inside and x >= 0 and y >= 0 and x <= w and y <= h
end
local function contains(b, x, y)
    return b and x >= b.x and x <= b.x + b.w and y >= b.y and y <= b.y + b.h
end
local function hit(x, y)
    for i = #boxes, 1, -1 do if contains(boxes[i], x, y) then return boxes[i] end end
end
local function clock(value)
    value = math.max(0, math.floor(value or 0))
    if value >= 3600 then return string.format('%d:%02d:%02d', math.floor(value / 3600), math.floor(value / 60) % 60, value % 60) end
    return string.format('%02d:%02d', math.floor(value / 60), value % 60)
end
local function command(...) pcall(mp.commandv, ...) end
local function rect(a, x, y, width, height, color, alpha)
    a:new_event(); a:append('{\\an7\\pos(0,0)\\bord0\\shad0\\1c&H' .. color .. string.format('&\\1a&H%02X&}', alpha or 0))
    a:draw_start(); a:rect_cw(x, y, x + width, y + height); a:draw_stop()
end
-- Measure with the same libass font and resolution that paint the title.
-- Never use a byte offset as a character count for a UTF-8 filename.
local measure = mp.create_osd_overlay('ass-events')
measure.hidden, measure.compute_bounds = true, true
local title_cache = {}
local function title_label(name, width)
    if width < 20 then return '' end
    if title_cache.name == name and title_cache.width == width and title_cache.dpi == dpi then
        return title_cache.label
    end
    local clean = name:gsub('%c', ' ')
    measure.res_x, measure.res_y = overlay.res_x, overlay.res_y
    local function fits(value)
        measure.data = '{\\an7\\pos(0,0)\\q2\\fnsans-serif\\fs17\\bord0\\shad0}' ..
            mp.command_native({'escape-ass', value})
        local ok, bounds = pcall(measure.update, measure)
        if ok and type(bounds)=='table' and bounds.x1 then return bounds.x1 <= width - 3 end
        -- Older players without overlay bounds still use single-line clipping.
        return #value * 9 <= width
    end
    local label = clean
    if not fits(clean) then
        local ext = clean:match('(%.[%w]+)$') or ''
        if #ext > 10 or not fits('… ' .. ext) then ext = '' end
        local stem = clean:sub(1, #clean - #ext)
        local suffix = ext == '' and '…' or '… ' .. ext
        local offsets = {0}
        for i in stem:gmatch('[%z\1-\127\194-\244][\128-\191]*()') do offsets[#offsets+1] = i-1 end
        local lo, hi = 1, #offsets
        while lo < hi do
            local mid = math.ceil((lo + hi) / 2)
            if fits(stem:sub(1, offsets[mid]) .. suffix) then lo = mid else hi = mid-1 end
        end
        label = stem:sub(1, offsets[lo]):gsub('%s+$', '') .. suffix
    end
    title_cache = {name=name, width=width, dpi=dpi, label=label}
    return label
end
local function box_text(a, value, x, y, width, height, size, color, centered)
    if width <= 0 or height <= 0 or value == '' then return end
    local escaped = mp.command_native({'escape-ass', tostring(value or '')}) or ''
    -- Anchor labels to their actual box instead of estimating a font baseline.
    a:new_event(); a:append(string.format('{\\an%d\\q2\\pos(%.2f,%.2f)\\clip(%.2f,%.2f,%.2f,%.2f)\\fnsans-serif\\fs%d\\bord0\\shad0\\1c&H%s&}%s',
        centered and 5 or 4, centered and x + width / 2 or x, y + height / 2,
        x, y, x + width, y + height, size, color or 'F4F1EB', escaped))
end
local function button(a, id, label, x, y, width, action)
    local b = {id = id, x = x, y = y, w = width, h = 28, action = action}
    boxes[#boxes + 1] = b
    local mx, my = pointer()
    if mouse_inside and contains(b, mx, my) then rect(a, x, y, width, 28, id=='close' and '4040D3' or '574737') end
    box_text(a, label, x, y, width, b.h, 16, white, true)
end
local function cross(a, x, y, r)
    a:new_event(); a:append('{\\an7\\pos(0,0)\\bord0\\shad0\\1c&HFFFFFF&}')
    a:draw_start()
    for i, p in ipairs({{-r,1-r},{1-r,-r},{0,-1},{r-1,-r},{r,1-r},{1,0},
                       {r,r-1},{r-1,r},{0,1},{1-r,r},{-r,r-1},{-1,0}}) do
        if i==1 then a:move_to(x+p[1],y+p[2]) else a:line_to(x+p[1],y+p[2]) end
    end
    a:draw_stop()
end
local function window_controls(a)
    button(a, 'minimize', '', w-102, 2, 32, function() command('cycle', 'window-minimized') end)
    button(a, 'maximize', '', w-68, 2, 32, function() command('cycle', 'window-maximized') end)
    button(a, 'close', '', w-34, 2, 32, function() command('quit') end)
    rect(a,w-92,16,12,2,white)
    local x = w-58
    rect(a,x,10,12,1.75,white); rect(a,x,20.25,12,1.75,white)
    rect(a,x,11.75,1.75,8.5,white); rect(a,x+10.25,11.75,1.75,8.5,white)
    cross(a,w-18,16,6.5)
end
local function circle(a, x, y, radius, color, outline)
    a:new_event()
    if outline then a:append('{\\an7\\pos(0,0)\\bord1.5\\shad0\\1a&HFF&\\3a&H00&\\3c&H' .. color .. '&}')
    else a:append('{\\an7\\pos(0,0)\\bord0\\shad0\\1a&H00&\\1c&H' .. color .. '&}') end
    a:draw_start()
    for i = 0, 32 do
        local angle = i * math.pi / 16
        local px, py = x + math.cos(angle) * radius, y + math.sin(angle) * radius
        if i == 0 then a:move_to(px, py) else a:line_to(px, py) end
    end
    a:draw_stop()
end
local function loop_points()
    return mp.get_property_number('ab-loop-a'), mp.get_property_number('ab-loop-b')
end
local function loop_message(value)
    mp.osd_message(value, 2)
    bottom_until = mp.get_time() + 2
    if draw then draw() end
end
local function clear_loop()
    mp.set_property('ab-loop-b', 'no')
    mp.set_property('ab-loop-a', 'no')
end
local function set_loop_point(point)
    if mp.get_property_bool('current-tracks/video/image', false) or not mp.get_property_bool('seekable', false) then
        loop_message(tr('seekable')); return
    end
    if point == 'clear' then clear_loop(); loop_message(tr('cleared')); return end
    local pos = mp.get_property_number('time-pos')
    if not pos then return end
    local a = loop_points()
    if point == 'a' then
        if mp.get_property_bool('eof-reached', false) then loop_message(tr('eof')); return end
        -- A starts a fresh range; never keep a stale B from the previous range.
        mp.set_property('ab-loop-b', 'no')
        mp.set_property_number('ab-loop-a', pos)
        loop_message(tr('start') .. clock(pos))
    elseif not a then
        loop_message(tr('set_a'))
    elseif pos <= a then
        loop_message(tr('order'))
    else
        -- mpv performs the loop in its playback engine, without a polling seek.
        mp.set_property('ab-loop-count', 'inf')
        mp.set_property_number('ab-loop-b', pos)
        loop_message(tr('finish') .. clock(pos) .. '\n' .. tr('active'))
    end
end
local function loop_markers(a, y, duration)
    if duration <= 0 then return end
    local first, last = loop_points()
    local function position(value) return clamp(value / duration * w, 8, w - 8) end
    if first and last then
        local left, right = clamp(first / duration * w, 0, w), clamp(last / duration * w, 0, w)
        rect(a, math.min(left, right), y + 3, math.abs(right - left), 7, accent, 120)
        if math.abs(position(last) - position(first)) < 18 then
            local x = clamp((position(first) + position(last)) / 2, 14, w - 14)
            rect(a, x - 13, y - 2, 26, 17, '302B26')
            box_text(a, 'AB', x - 13, y - 2, 26, 17, 11, accent, true)
            return
        end
    end
    for _, entry in ipairs({{first, 'A'}, {last, 'B'}}) do
        if entry[1] then
            local x = position(entry[1])
            circle(a, x, y + 6.5, 7, '302B26')
            circle(a, x, y + 6.5, 7, accent, true)
            box_text(a, entry[2], x - 7, y - 0.5, 14, 14, 10, 'F4F1EB', true)
        end
    end
end
local function toggle_play()
    if mp.get_property_bool('eof-reached', false) then
        command('seek', 0, 'absolute+exact')
        mp.set_property_bool('pause', false)
    else
        command('cycle', 'pause')
    end
end
local function play_button(a, x, y)
    button(a, 'play', '', x, y, 30, toggle_play)
    circle(a, x + 15, y + 14, 13, accent, true)
    if mp.get_property_bool('pause') or mp.get_property_bool('eof-reached', false) then
        a:new_event(); a:append('{\\an7\\pos(0,0)\\bord0\\shad0\\1a&H00&\\1c&H' .. accent .. '&}')
        a:draw_start(); a:move_to(x + 11, y + 7); a:line_to(x + 22, y + 14); a:line_to(x + 11, y + 22); a:draw_stop()
    else
        rect(a, x + 10, y + 7, 3, 14, accent); rect(a, x + 18, y + 7, 3, 14, accent)
    end
end
local function speaker(a, x, y, muted)
    button(a, 'mute', '', x, y, 28, function() command('cycle', 'mute') end)
    local color = white
    a:new_event(); a:append('{\\an7\\pos(0,0)\\bord0\\shad0\\1a&H00&\\1c&H' .. color .. '&}')
    a:draw_start();a:move_to(x + 4,y + 10);a:line_to(x + 9,y + 10);a:line_to(x + 15,y + 5);a:line_to(x + 15,y + 23);a:line_to(x + 9,y + 18);a:line_to(x + 4,y + 18);a:draw_stop()
    if muted then cross(a,x+22,y+14,4.5)
    else
        for _, r in ipairs({6, 10}) do
            a:new_event();a:append('{\\an7\\pos(0,0)\\bord0\\shad0\\1a&H00&\\1c&H' .. color .. '&}')
            a:draw_start()
            for i=0,12 do local angle=(-60+i*10)*math.pi/180;local px,py=x+15+math.cos(angle)*r,y+14+math.sin(angle)*r;if i==0 then a:move_to(px,py)else a:line_to(px,py)end end
            for i=12,0,-1 do local angle=(-60+i*10)*math.pi/180;a:line_to(x+15+math.cos(angle)*(r-1.5),y+14+math.sin(angle)*(r-1.5))end
            a:draw_stop()
        end
    end
end
local function fullscreen_button(a, x, y)
    button(a, 'fullscreen', '', x, y, 32, function() command('cycle', 'fullscreen') end)
    for _, offset in ipairs({{6,5,1,1},{25,5,-1,1},{6,23,1,-1},{25,23,-1,-1}})do
        local xx,yy=x+offset[1],y+offset[2]
        rect(a, math.min(xx,xx+offset[3]*6), yy, 8, 2, white)
        rect(a, xx, math.min(yy,yy+offset[4]*6), 2, 8, white)
    end
end
local function target_time(b, x, duration)
    return clamp((x - b.x) / b.w, 0, 1) * duration
end
local function scrub(b, x, final)
    local duration, now = number('duration'), mp.get_time()
    if duration <= 0 or not mp.get_property_bool('seekable', false) then return end
    local target = target_time(b, x, duration)
    if final then
        -- Keep the thumb at release until the decoder supplies the precise frame.
        pending_seek, pending_until = target, now + 0.6
        command('seek', target, 'absolute+exact')
    elseif now >= b.next_preview and b.preview ~= target then
        -- Prefer responsive pointer feedback to decoding a full GOP per mouse event.
        b.next_preview, b.preview = now + 0.12, target
        command('seek', target, 'absolute+keyframes')
    end
end
local function reveal_controls()
    bottom_until = mp.get_time() + 1.2
    draw()
end
local function step(seconds)
    if not dragging and mp.get_property_bool('seekable', false) then
        pending_seek = nil
        command('seek', seconds, 'relative+exact')
        reveal_controls()
    end
end
local function change_speed(delta)
    local value = delta == 0 and 1 or clamp(number('speed',1)+delta,0.25,4)
    mp.set_property_number('speed',value)
    mp.osd_message(string.format('%gx',value),0.8)
    reveal_controls()
end
local function volume(b, x, y)
    mp.set_property_number('volume', clamp((b.y + b.h - y) / b.h, 0, 1) * 100)
end
local function pointer_move()
    mouse_inside = true
    if w <= 0 or h <= 0 then return end
    local x, y, hover = pointer()
    if not hover then
        if dragging and dragging.id == 'seek' then scrub(dragging, dragging.last_x, true) end
        dragging, pressed = nil, nil; top_until, bottom_until = 0, 0
    else
        local now = mp.get_time()
        if y <= 40 then top_until = now + 1 end
        if y >= h - bar - 8 or dragging then bottom_until = now + 1 end
        if dragging then
            if dragging.id == 'seek' then
                dragging.last_x = x
                scrub(dragging, x, false)
            else volume(dragging, x, y) end
        elseif not top_visible and not bottom_visible and now >= top_until and now >= bottom_until then
            return
        end
    end
    draw()
end
local function down()
    local x, y = pointer(); local b = hit(x, y); pressed = b
    if b and (b.id == 'seek' or b.id == 'volume') then
        dragging = b
        if b.id == 'seek' then
            b.next_preview, b.last_x = mp.get_time() + 0.08, x
        else volume(b, x, y) end
    end
    draw()
end
local function up()
    local x, y = pointer(); local b = hit(x, y)
    if dragging and dragging.id == 'seek' then scrub(dragging, x, true) end
    if pressed and b and pressed.id == b.id and pressed.action then pressed.action() end
    dragging, pressed = nil, nil; draw()
end
local function wheel(delta)
    local x, y = pointer(); local b = hit(x, y)
    if b and b.id == 'seek' then step(delta * 5)
    else mp.set_property_number('volume', clamp(number('volume', 100) + delta * 5, 0, 100)) end
    draw()
end
draw = function()
    local width, height = mp.get_osd_size()
    if not width or not height or width <= 0 or height <= 0 then return end
    dpi = math.min(clamp(number('display-hidpi-scale', 1), 1, 5), math.max(1, math.min(width/200, height/110)))
    w, h = width / dpi, height / dpi
    local image = mp.get_property_bool('current-tracks/video/image', false)
    extra = not image and w >= 220
    bar = image and 36 or 48
    local now = mp.get_time()
    local mx, my, inside = pointer()
    local mute_x = w - (extra and 134 or 40)
    local popup_h = math.min(116, h - bar - 8)
    local popup = {x=clamp(mute_x-8,6,w-50),y=h-bar-popup_h-4,w=44,h=popup_h}
    local over_volume = inside and contains({x=mute_x-4,y=h-32,w=36,h=32},mx,my)
    local over_popup = inside and volume_open and contains(popup,mx,my)
    if over_volume or over_popup or (dragging and dragging.id=='volume') then volume_until=now+0.35 end
    volume_open = not image and popup_h>=40 and now<volume_until
    top_visible = force_visible or (inside and my <= 32) or now < top_until
    bottom_visible = force_visible or dragging ~= nil or volume_open or (inside and my >= h - bar) or now < bottom_until
    local res_x, res_y = math.floor(w + 0.5), math.floor(h + 0.5)
    local resized = overlay.res_x ~= res_x or overlay.res_y ~= res_y
    overlay.res_x, overlay.res_y = res_x, res_y
    boxes = {}
    local a = assdraw.ass_new()
    if top_visible then
        rect(a, 0, 0, w, 32, '201710', 44)
        -- Match the window title even when the file contains a malformed title tag.
        local title = mp.get_property('filename', tr('player'))
        box_text(a, title_label(title,w-120), 10, 0, w-120, 32, 17, white, false)
        window_controls(a)
    end
    if bottom_visible and image then
        local y = h - bar
        rect(a, 0, y, w, bar, '201710', 44)
        local actions = {
            {'image-out', tr('zoom_out'), function() command('add', 'video-zoom', -0.25) end},
            {'image-in', tr('zoom_in'), function() command('add', 'video-zoom', 0.25) end},
            {'image-reset', tr('reset'), function() mp.set_property_number('video-zoom', 0); mp.set_property_number('video-pan-x', 0); mp.set_property_number('video-pan-y', 0) end},
            {'image-rotate', tr('rotate'), function() mp.set_property_number('video-rotate', (number('video-rotate') + 90) % 360) end},
        }
        local widths = {en=80, ja=74, ko=58, de=112, fr=98, es=100}
        local width = widths[options.language] or 46
        local compact = (width + 4) * 4 + 12 > w
        local symbols = {'−', '+', '1:1', '↻'}
        if compact then width = math.max(24, math.min(46, math.floor((w - 12) / 4) - 4)) end
        for i, entry in ipairs(actions) do
            local x = 8 + (i - 1) * (width + 4)
            if x + width <= w then button(a, entry[1], compact and symbols[i] or entry[2], x, y + 4, width, entry[3]) end
        end
    elseif bottom_visible then
        local y = h - bar
        rect(a, 0, y, w, bar, '201710', 44)
        local duration, pos = number('duration'), number('time-pos')
        local sb = {id = 'seek', x = 0, y = y, w = math.max(16,w), h = 16}
        boxes[#boxes+1]=sb
        local scrubbing = dragging and dragging.id=='seek'
        local hint = duration>0 and (scrubbing or (inside and contains(sb,mx,my))) and mp.get_property_bool('seekable',false)
        local target = target_time(sb,mx,duration)
        if scrubbing and hint then pos = target
        elseif pending_seek and now < pending_until then pos = pending_seek end
        local progress=sb.w*clamp(duration>0 and pos/duration or 0,0,1)
        local thickness=hint and 5 or 3
        local track_y=y+6.5-thickness/2
        rect(a, 0, track_y, w, thickness, '948C84', 24)
        rect(a, 0, track_y, progress, thickness, accent)
        local radius=hint and 6 or 4
        circle(a,clamp(progress,radius,w-radius),y+6.5,radius,accent)
        loop_markers(a,y,duration)
        if hint then
            local label=clock(target)
            local width=math.min(w,22+9*#label)
            local left=clamp(mx-width/2,0,w-width)
            rect(a,left,y-31,width,26,'201710',12)
            box_text(a,label,left,y-31,width,26,16,white,true)
            if not scrubbing then rect(a,clamp(mx-1,0,w-2),y+1,2,11,white) end
        end
        local row = y+17
        play_button(a,8,row)
        local available=math.max(0,mute_x-60)
        if available>=40 then
            local value=available>=(duration>=3600 and 170 or 115) and clock(pos)..' / '..clock(duration)or clock(pos)
            box_text(a,value,50,row,available,28,16,white,false)
        end
        local muted=mp.get_property_bool('mute')
        speaker(a,mute_x,row,muted)
        if extra then
            button(a,'speed',string.format('%gx',number('speed',1)),mute_x+36,row,50,function()
                local current=number('speed',1);mp.set_property_number('speed',current>=2 and 0.75 or current+0.25)
            end)
            fullscreen_button(a,w-40,row)
        end
        if volume_open then
            rect(a,popup.x,popup.y,popup.w,popup.h,'302B26',25)
            local vb={id='volume',x=popup.x+5,y=popup.y+9,w=popup.w-10,h=popup.h-35}
            boxes[#boxes+1]=vb
            local level=clamp(number('volume',100),0,100)
            local xx=popup.x+popup.w/2
            local yy=vb.y+vb.h*(1-level/100)
            rect(a,xx-1.5,vb.y,3,vb.h,'77716A')
            rect(a,xx-1.5,yy,3,vb.y+vb.h-yy,accent)
            circle(a,xx,yy,4.5,accent)
            box_text(a,string.format('%d%%',math.floor(level+0.5)),popup.x,popup.y+popup.h-24,popup.w,24,12,nil,true)
        end
    end
    if overlay.data ~= a.text or resized then
        overlay.data = a.text
        overlay:update()
    end
    if tick then if top_visible or bottom_visible then tick:resume() else tick:kill() end end
    -- Mouse regions and diagnostic geometry don't change on every seek or tick.
    local state = table.concat({width,height,dpi,bar,top_visible and 1 or 0,
        bottom_visible and 1 or 0,volume_open and 1 or 0,options.language},':')
    if state == last_layout then return end
    last_layout = state
    mp.set_mouse_area(0, 0, width, height, 'hamster-watch')
    mp.set_mouse_area(0, bottom_visible and (h - bar) * dpi or 0, bottom_visible and width or 0, bottom_visible and height or 0, 'hamster-bottom')
    mp.set_mouse_area(top_visible and math.max(0, w - 102) * dpi or 0, 0, top_visible and width or 0, top_visible and 32 * dpi or 0, 'hamster-top')
    mp.set_mouse_area(volume_open and popup.x*dpi or 0,volume_open and popup.y*dpi or 0,volume_open and (popup.x+popup.w)*dpi or 0,volume_open and (popup.y+popup.h)*dpi or 0,'hamster-volume')
    -- Read-only layout metadata supports diagnostics and real-player tests.
    local layout = {kind = image and 'image' or 'video', mode = 'full', width = w, height = h, font = 17 * dpi, scale = dpi, bottom = bottom_visible, top = top_visible, bar = bar, controls = {}}
    if top_visible then layout.title = title_cache.label end
    for _, b in ipairs(boxes) do layout.controls[#layout.controls + 1] = {id = b.id, x = b.x * dpi, y = b.y * dpi, w = b.w * dpi, h = b.h * dpi} end
    pcall(mp.set_property_native, 'user-data/hamster-controls', layout)
end

mp.add_forced_key_binding('Ctrl+w', 'hamster-close', function() command('quit') end)
mp.add_forced_key_binding('Ctrl+1', 'hamster-loop-a', function() set_loop_point('a') end)
mp.add_forced_key_binding('Ctrl+2', 'hamster-loop-b', function() set_loop_point('b') end)
mp.add_forced_key_binding('Ctrl+3', 'hamster-loop-clear', function() set_loop_point('clear') end)
tick = mp.add_periodic_timer(0.15, function() draw() end); tick:kill()
mp.set_key_bindings({{'mouse_move', pointer_move}, {'mouse_leave', function()
    if dragging and dragging.id=='seek' then scrub(dragging, dragging.last_x, true) end
    mouse_inside = false; volume_until=0;volume_open=false;top_until, bottom_until = 0, 0
    dragging, pressed = nil, nil; draw()
end}}, 'hamster-watch', 'force')
mp.enable_key_bindings('hamster-watch', 'allow-vo-dragging+allow-hide-cursor')
for _, section in ipairs({'hamster-bottom', 'hamster-top', 'hamster-volume'}) do
    mp.set_key_bindings({{'mbtn_left', up, down}, {'mbtn_left_dbl', 'ignore'}, {'wheel_up', function() wheel(1) end}, {'wheel_down', function() wheel(-1) end}}, section, 'force')
    mp.enable_key_bindings(section)
end
for _, name in ipairs({'osd-dimensions', 'display-hidpi-scale', 'pause', 'eof-reached', 'mute', 'volume', 'duration', 'speed', 'filename', 'fullscreen', 'current-tracks/video/image', 'video-zoom', 'video-rotate', 'ab-loop-a', 'ab-loop-b'}) do
    mp.observe_property(name, 'native', function() draw() end)
end
mp.register_script_message('hamster-controls-show', function(value) force_visible = value == 'yes'; draw() end)
mp.register_event('shutdown', function() measure:remove(); overlay:remove() end)
mp.register_event('playback-restart', function()
    if pending_seek then pending_seek = nil; draw() end
end)
local video_keys = {
    {'SPACE','play',function() toggle_play(); reveal_controls() end},
    {'LEFT','back',function() step(-5) end,true},
    {'RIGHT','forward',function() step(5) end,true},
    {'Shift+LEFT','fine-back',function() step(-1) end,true},
    {'Shift+RIGHT','fine-forward',function() step(1) end,true},
    {'[','slower',function() change_speed(-0.25) end,true},
    {']','faster',function() change_speed(0.25) end,true},
    {'BS','normal-speed',function() change_speed(0) end},
}
mp.register_event('file-loaded', function()
    last_layout, pending_seek = nil, nil
    dragging, pressed = nil, nil
    fit_video_area()
    local image = mp.get_property_bool('current-tracks/video/image',false)
    for _, key in ipairs(video_keys) do
        local id = 'hamster-video-' .. key[2]
        if image then mp.remove_key_binding(id)
        else mp.add_forced_key_binding(key[1], id, key[3], {repeatable=key[4] or false}) end
    end
    clear_loop(); draw()
end)
