-- Hamster Toolbox native media controls. MIT; no third-party controller code.
local assdraw = require 'mp.assdraw'
local overlay = mp.create_osd_overlay('ass-events')
local boxes, dragging, pressed = {}, nil, nil
local w, h, dpi, bar, extra = 0, 0, 1, 48, false
local volume_until, volume_open = 0, false
local accent = 'CBEA75'
local white = 'FFFFFF'
local top_until, bottom_until = 0, 0
local top_visible, bottom_visible = false, false
local force_visible = false
local mouse_inside = false
local last_layout
local pending_seek, pending_until = nil, 0
local draw
local tick
local cc_on, cc_line, cc_second = false, '', ''
local function toggle_cc()
    if not mp.get_property_bool('current-tracks/video/image', false) then
        mp.set_property_number('user-data/hamster-cc-trigger', mp.get_time())
    end
end
mp.register_script_message('hamster-cc', function(state, line, second)
    cc_on, cc_line, cc_second = state == 'on', line or '', second or ''
    if draw then draw() end
    pcall(mp.set_property_native, 'user-data/hamster-cc', {enabled=cc_on, main=cc_line, secondary=cc_second})
end)
mp.add_forced_key_binding('Ctrl+s', 'hamster-captions', toggle_cc)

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
-- ASS colors are BGR. Draw icons as paths so missing glyphs and system
-- text scaling cannot change the controls' geometry.
local panel, hover, inset, muted_text = '241F1A','403832','332D27','C8BCB1'
local function round_rect(a,x,y,width,height,r,color,alpha)
    if width<=0 or height<=0 then return end
    r=math.min(r,width/2,height/2)
    a:new_event()
    a:append(string.format('{\\an7\\pos(0,0)\\bord0\\shad0\\1c&H%s&\\1a&H%02X&}',color,alpha or 0))
    a:draw_start()
    for c=0,3 do
        local cx=x+((c==0 or c==3) and width-r or r)
        local cy=y+(c<2 and height-r or r)
        for j=0,5 do
            local angle=(c+j/5)*math.pi/2
            local xx,yy=cx+math.cos(angle)*r,cy+math.sin(angle)*r
            if c+j==0 then a:move_to(xx,yy) else a:line_to(xx,yy) end
        end
    end
    a:draw_stop()
end
local function stroke(a,x,y,dx,dy,color,weight)
    local k=(weight or 1.7)*.5/math.sqrt(dx*dx+dy*dy)
    local xx,yy=-dy*k,dx*k
    a:new_event(); a:append('{\\an7\\pos(0,0)\\bord0\\shad0\\1c&H'..color..'&}')
    a:draw_start(); a:move_to(x-xx,y-yy); a:line_to(x+xx,y+yy)
    a:line_to(x+dx+xx,y+dy+yy); a:line_to(x+dx-xx,y+dy-yy); a:draw_stop()
end
local function chevron(a,x,y,d,color)
    stroke(a,x-2*d,y-4,4*d,4,color)
    stroke(a,x+2*d,y,-4*d,4,color)
end
local function card(a,x,y,width,height)
    round_rect(a,x-2,y+1,width+4,height+4,14,'000000',190)
    round_rect(a,x,y,width,height,12,'504940')
    round_rect(a,x+1,y+1,width-2,height-2,11,panel)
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
        centered=="end" and 6 or centered and 5 or 4, centered=="end" and x+width or centered and x + width / 2 or x, y + height / 2,
        x, y, x + width, y + height, size, color or 'F4F1EB', escaped))
end
local function button(a, id, label, x, y, width, action)
    local b = {id = id, x = x, y = y, w = width, h = 28, action = action}
    boxes[#boxes + 1] = b
    local mx, my = pointer()
    if mouse_inside and contains(b, mx, my) then round_rect(a, x, y, width, 28, 7, id=='close' and '4040D3' or hover) end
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
    circle(a, x + 15, y + 14, 13, accent)
    if mp.get_property_bool('pause') or mp.get_property_bool('eof-reached', false) then
        a:new_event(); a:append('{\\an7\\pos(0,0)\\bord0\\shad0\\1a&H00&\\1c&H' .. panel .. '&}')
        a:draw_start(); a:move_to(x + 11, y + 7); a:line_to(x + 22, y + 14); a:line_to(x + 11, y + 22); a:draw_stop()
    else
        rect(a, x + 10, y + 7, 3, 14, panel); rect(a, x + 18, y + 7, 3, 14, panel)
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
-- The service sends the same choices as the browser. Overrides stay in
-- this mpv instance. Keep the speech track selector separate from language.
local cc_view, cc_fields = {}, {}
local cc_open, cc_field, cc_page, cc_pages = false, nil, 1, 1
local cc_jobs = {}
local function cc_action(key)
    mp.set_property_native('user-data/hamster-cc-action', {key=key,stamp=mp.get_time()})
end
mp.register_script_message('hamster-cc-jobs',function(json)
    cc_jobs = require('mp.utils').parse_json(json) or {}
    mp.set_property_native('user-data/hamster-cc-jobs',cc_jobs)
    if cc_open then draw() end
end)
local speed_field={Key='Speed',Label='播放速度',English='Playback speed',Choices={}}
for _,speed in ipairs({0.5,0.75,1,1.25,1.5,1.75,2,2.5,3}) do
    local label=string.format('%g×',speed)
    table.insert(speed_field.Choices,{tostring(speed),label,label})
end
local function set_menu(open,field)
    local was_cc=cc_open and cc_field~=speed_field
    local is_cc=open and field~=speed_field
    if was_cc~=is_cc then cc_action(is_cc and 'open' or 'close') end
    cc_open,cc_field,cc_page=open,open and field or nil,1
    if open then
        mp.add_forced_key_binding('ESC','hamster-menu-back',function()
            if cc_field and cc_field~=speed_field then set_menu(true,nil)
            else set_menu(false,nil) end
            draw()
        end)
    else
        mp.remove_key_binding('hamster-menu-back')
    end
end
local function cc_menu()
    if #cc_fields==0 or mp.get_property_bool('current-tracks/video/image',false) then return end
    set_menu(not cc_open or cc_field==speed_field,nil)
    draw()
end
mp.add_forced_key_binding('Ctrl+Shift+s', 'hamster-caption-menu', cc_menu)
mp.register_script_message('hamster-cc-settings',function(json)
    local data = require('mp.utils').parse_json(json)
    if not data then return end
    cc_view, cc_fields = data.View, data.Fields
    draw()
end)

local cc_copy = {}
mp.register_script_message('hamster-cc-language',function(json)
    cc_copy = require('mp.utils').parse_json(json) or {}
    draw()
end)
local function draw_cc_menu(a, mx, my)
    local zh = options.language:sub(1,2)=='zh'
    local label,idx = zh and 'Label' or 'English',zh and 2 or 3
    local speed=cc_field==speed_field
    local items=cc_field and cc_field.Choices or cc_fields
    local cols=(cc_field and #items>8 and w>=370) and 2 or 1
    local width=math.min(w-16,cols==2 and (speed and 248 or 356) or (cc_field and 276 or 320))
    local room=h-bar-16
    local header=room<136 and 28 or 40
    local actions=cc_field and 0 or (room<136 and 27 or 36)
    local field_room=room-header-actions-10
    local step=clamp(math.floor(field_room/math.min(7,math.ceil(#items/cols))),25,34)
    local rows=math.max(1,math.min(8,math.ceil(#items/cols),math.floor(field_room/step)))
    local count=rows*cols
    cc_pages=math.ceil(#items/count)
    cc_page=clamp(cc_page,1,cc_pages)
    local height=rows*step+header+actions+10
    local x,y=w-width-9,math.max(1,h-bar-height-6)
    card(a,x,y,width,height)
    local function cell(id,left,top,len,ht,action,active)
        local b={id='cc-'..id,x=left,y=top,w=len,h=ht,action=action}
        boxes[#boxes+1]=b
        local over=mouse_inside and contains(b,mx,my)
        if over or active then round_rect(a,left,top,len,ht,6,active and '494735' or hover) end
        return over
    end
    local cy=y+header/2
    local right=x+width-34
    cell('close',right,cy-12,24,24,function()set_menu(false,nil)end)
    cross(a,right+12,cy,5)
    if cc_pages>1 then
        for _,d in ipairs({-1,1}) do
            local xx=right-62+32*d
            cell('page'..d,xx,cy-12,24,24,function()cc_page=clamp(cc_page+d,1,cc_pages)end)
            chevron(a,xx+12,cy,d,(cc_page+d<1 or cc_page+d>cc_pages) and '73685B' or white)
        end
        box_text(a,cc_page..'/'..cc_pages,right-70,cy-12,40,24,14,muted_text,true)
        right=right-94
    end
    if not cc_field and right-x>=158 then
        local sx=right-45
        cell('toggle',sx-2,cy-13,38,26,toggle_cc)
        round_rect(a,sx,cy-9,34,18,9,cc_on and accent or '655950')
        circle(a,sx+(cc_on and 25 or 9),cy,6,cc_on and panel or white)
        right=sx-6
    end
    local left=x+14
    if cc_field and not speed then
        cell('back',x+6,cy-12,24,24,function()set_menu(true,nil)end)
        chevron(a,x+17,cy,-1,white)
        left=x+33
    end
    local title=cc_field and (cc_copy[cc_field.Label] or cc_field[label]) or cc_copy['AI 字幕'] or (zh and 'AI 字幕' or 'AI captions')
    box_text(a,title,left,y,right-left,header,18,white)
    rect(a,x+12,y+header-1,width-24,1,'433B34')
    local cw=(width-14)/cols
    if not cc_field then
        local j=cc_jobs
        local done,total=j.Done or 0,j.Total or 0
        local complete=done==total and total>0 and not j.Running and not j.Checking
        local top=y+header+4
        local ht=actions-4
        local function job_button(id,left,len,text,ready,key)
            round_rect(a,left,top,len,ht,6,ready and '494735' or inset)
            cell(id,left,top,len,ht,key and function()cc_action(key)end)
            box_text(a,text,left+3,top,len-6,ht,width<268 and 13 or 15,ready and accent or key and white or muted_text,true)
        end
        if j.Running then
            local name=cc_copy['取消生成'] or 'Cancel'
            job_button('generate',x+7,cw,name..'  ·  '..done..' / '..total,false,'cancel')
        else
            local split=math.floor(cw*0.44)
            local warm=j.Warming and '预热中…' or j.Warmed and '模型已就绪' or '预热模型'
            job_button('warm',x+7,split-3,cc_copy[warm] or warm,j.Warmed,not j.Warming and not j.Warmed and 'warm')
            local batch=j.Checking and '检查缓存…' or j.Cache==false and '缓存已关闭' or complete and '全片已缓存' or '预生成全片'
            job_button('generate',x+10+split,cw-split-3,cc_copy[batch] or batch,complete,not j.Checking and not j.Warming and not complete and 'generate')
        end
        if total>0 and done>0 and not complete and not j.Checking then
            rect(a,x+10,top+ht-2,(cw-6)*done/total,2,accent)
        end
    end
    for i=0,count-1 do
        local item=items[(cc_page-1)*count+i+1]
        if not item then break end
        local xx,yy=x+7+(i%cols)*cw,y+header+actions+4+math.floor(i/cols)*step
        local mid=yy+step/2
        if cc_field then
            local key=cc_field.Key
            local on=speed and number('speed')==tonumber(item[1]) or cc_view[key]==item[1]
            cell(key..'-'..item[1],xx+1,yy+1,cw-2,step-2,function()
                if speed then
                    mp.set_property_number('speed',tonumber(item[1]))
                    set_menu(false,nil)
                else
                    cc_view[key]=item[1]
                    mp.set_property_native('user-data/hamster-cc-view',cc_view)
                    cc_field,cc_page=nil,1
                end
            end,on)
            if on then
                stroke(a,xx+cw-24,mid,4,4,accent,2)
                stroke(a,xx+cw-20,mid+4,8,-9,accent,2)
            end
            if key=='Color' then
                circle(a,xx+16,mid,5,({yellow='85E5FF',cyan='FFEB85'})[item[1]] or white)
            end
            local indent=key=='Color' and 30 or 11
            box_text(a,cc_copy[item[2]] or item[idx],xx+indent,yy,cw-44,step,16,on and accent or white)
        else
            local val=''
            for _,choice in ipairs(item.Choices) do
                if choice[1]==cc_view[item.Key] then val=cc_copy[choice[2]] or choice[idx] end
            end
            if item.Key=='Size' and i>0 then rect(a,xx+7,yy-0.5,cw-14,1,'433B34') end
            local over=cell(item.Key,xx,yy+1,cw,step-2,function()cc_field,cc_page=item,1 end)
            box_text(a,cc_copy[item.Label] or item[label],xx+8,yy,cw*.43,step,16,white)
            box_text(a,val,xx+cw*.45,yy,cw*.55-27,step,15,over and accent or muted_text,'end')
            chevron(a,xx+cw-13,mid,1,over and accent or '96887D')
        end
    end
end

local dark_bounds={}
local function draw_captions(a)
    local function safe(value) return mp.command_native({'escape-ass',value}) or '' end
    local size=math.floor(clamp(math.min(w/30,h/18),16,50)*(tonumber(cc_view.Size) or 100)/100)
    local color=({yellow='85E5FF',cyan='FFEB85'})[cc_view.Color] or white
    local pos=cc_view.Position
    local anchor,y=2,h-math.max(12,h*.05,bottom_visible and bar+8 or 0)
    if pos=='top' then anchor,y=8,math.max(12,h*.05,top_visible and 38 or 0)
    elseif pos=='middle' then anchor,y=5,h/2 end
    local outline=cc_view.Background=='none' and 0 or 2
    local text=string.format('{\\an%d\\pos(%.1f,%.1f)\\q0\\fnsans-serif\\fs%d\\bord%d\\shad0\\1c&H%s&\\3c&H101010&}%s',
        anchor,w/2,y,size,outline,color,safe(cc_line))
    if cc_second~='' then
        text=text..string.format('\\N{\\fs%d\\1c&HE2E2E2&}%s',math.floor(size*.78),safe(cc_second))
    end
    if cc_view.Background=='dark' then
        if dark_bounds.text~=text or dark_bounds.w~=w or dark_bounds.h~=h then
            measure.res_x,measure.res_y,measure.data=overlay.res_x,overlay.res_y,text
            local ok,b=pcall(measure.update,measure)
            dark_bounds={text=text,w=w,h=h,box=ok and b}
        end
        local b=dark_bounds.box
        if type(b)=='table' and b.x1 then rect(a,b.x0-6,b.y0-3,b.x1-b.x0+12,b.y1-b.y0+6,'000000',84) end
    end
    a:new_event(); a:append(text)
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
    if cc_open and not b then set_menu(false,nil);draw();return end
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
    if cc_open then cc_page=clamp(cc_page-delta,1,cc_pages)
    elseif b and b.id == 'seek' then step(delta * 5)
    else mp.set_property_number('volume', clamp(number('volume', 100) + delta * 5, 0, 100)) end
    draw()
end
-- The bitmap uses physical pixels. The ASS panel and pointer use logical
-- units. Only request a frame for the original video being played by Go.
local preview = {seq=0}
local function hide_frame()
    if preview.shown then
        command('overlay-remove', 17)
        preview.shown = nil
        mp.set_property_native('user-data/hamster-preview', {visible=false})
    end
end
local function stop_preview()
    if not preview.target then return end
    if preview.timer then preview.timer:kill() end
    hide_frame()
    if preview.pending then
        mp.set_property_native('user-data/hamster-preview-request', {seq=0})
    end
    preview = {seq=preview.seq, path=preview.path}
end

-- One outstanding request per player. While decoding, just replace target.
-- A very brief pass across the bar should not launch a decoder.
local function schedule_preview()
    -- A lost IPC reply must not suppress later positions for this entire hover.
    if preview.pending and mp.get_time()-preview.last > 5 then preview.pending = nil end
    if preview.timer or preview.pending or preview.sent == preview.target.key then return end
    local delay = preview.last and math.max(0, preview.last + 0.1 - mp.get_time()) or 0.065
    preview.timer = mp.add_timeout(delay, function()
        preview.timer = nil
        local r = preview.target
        if not r or preview.sent == r.key then return end
        preview.seq = preview.seq + 1
        preview.last, preview.sent, preview.pending = mp.get_time(), r.key, r
        mp.set_property_native('user-data/hamster-preview-request', {seq=preview.seq, ms=r.ms, w=r.w, h=r.h})
    end)
end
mp.register_script_message('hamster-preview-frame', function(seq, file)
    if not preview.pending or tonumber(seq) ~= preview.seq then return end
    local r = preview.pending
    preview.pending = nil
    r.file = file ~= '' and file or nil
    preview.frame = r
    draw()
end)

local function draw_seek_hint(a, mx, y, target, duration)
    local label = clock(target)
    local width = math.min(w, 22 + 9 * #label)
    local aspect = number('video-params/aspect')
    if number('video-params/rotate') % 180 == 90 and aspect > 0 then aspect = 1/aspect end
    local tw = math.min(208, w-24, math.min(128, y-74)*aspect)
    if aspect > 0 and tw >= 32 and tw/aspect >= 24 and preview.path == mp.get_property('path') then
        local dw, dh = math.floor(tw*dpi+0.5), math.floor(tw/aspect*dpi+0.5)
        local scale = math.min(1, 384/dw, 240/dh)
        local rw, rh = math.floor(dw*scale), math.floor(dh*scale)
        local ms = math.floor(math.min(target, math.max(0,duration-0.12))*4)*250
        local key = table.concat({ms,rw,rh}, ':')
        preview.target = {ms=ms, w=rw, h=rh, key=key}
        schedule_preview()
        local frame = preview.frame
        -- Never show a frame from a different part of the timeline after a jump.
        if frame and frame.file and frame.w == rw and frame.h == rh and
            math.abs(frame.ms-ms) <= math.min(1500, duration*1000*32/w) then
            width = math.max(width, dw/dpi+6)
            local left = clamp(mx-width/2, 4, w-width-4)
            local x = math.floor((left+width/2)*dpi-dw/2+0.5)
            local top = math.floor((y-31)*dpi-dh+0.5)
            local shown = table.concat({frame.key,x,top,dw,dh}, ':')
            if preview.shown ~= shown then
                local _, err = mp.command_native({'overlay-add',17,x,top,frame.file,0,'bgra',rw,rh,rw*4,dw,dh})
                if not err then
                    preview.shown = shown
                    mp.set_property_native('user-data/hamster-preview', {visible=true,time=frame.ms/1000,x=x,y=top,w=dw,h=dh})
                else
                    frame.file = nil
                end
            end
            if preview.shown == shown then
                round_rect(a,left,y-34-dh/dpi,width,29+dh/dpi,7,panel,4)
                box_text(a,label,left,y-31,width,26,16,white,true)
                return
            end
        end
    else
        stop_preview()
    end
    hide_frame()
    local left = clamp(mx-width/2,0,w-width)
    round_rect(a,left,y-31,width,26,7,panel,12)
    box_text(a,label,left,y-31,width,26,16,white,true)
end

draw = function()
    local width, height = mp.get_osd_size()
    if not width or not height or width <= 0 or height <= 0 then stop_preview(); return end
    local showing_hint = false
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
    volume_open = not cc_open and not image and popup_h>=40 and now<volume_until
    top_visible = force_visible or (inside and my <= 32) or now < top_until
    bottom_visible = cc_open or force_visible or dragging ~= nil or volume_open or (inside and my >= h - bar) or now < bottom_until
    local res_x, res_y = math.floor(w + 0.5), math.floor(h + 0.5)
    local resized = overlay.res_x ~= res_x or overlay.res_y ~= res_y
    overlay.res_x, overlay.res_y = res_x, res_y
    boxes = {}
    local a = assdraw.ass_new()
    if cc_on and cc_line ~= '' and not image then
        draw_captions(a)
    end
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
        rect(a, 0, y, w, bar, '191511', 22)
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
        rect(a, 0, track_y, w, thickness, '7D756D', 44)
        rect(a, 0, track_y, progress, thickness, accent)
        local radius=hint and 6 or 4
        circle(a,clamp(progress,radius,w-radius),y+6.5,radius,accent)
        loop_markers(a,y,duration)
        if hint and not cc_open and not volume_open then
            showing_hint = true
            draw_seek_hint(a,mx,y,target,duration)
            if not scrubbing then rect(a,clamp(mx-1,0,w-2),y+1,2,11,white) end
        end
        local row = y+17
        play_button(a,8,row)
        local cc_width=mute_x>=122 and 72 or 0
        local available=math.max(0,mute_x-60-cc_width)
        if cc_width>0 then
            local cx=mute_x-cc_width
            local active=cc_open and cc_field~=speed_field
            round_rect(a,cx,row+1,64,26,8,cc_on and '423A28' or inset)
            button(a,'captions','',cx,row,36,toggle_cc)
            box_text(a,'CC',cx,row,36,28,17,cc_on and accent or white,true)
            rect(a,cx+36,row+7,1,14,'726658')
            button(a,'cc-menu','',cx+37,row,27,cc_menu)
            local sign=active and -1 or 1
            stroke(a,cx+45,row+14+2*sign,5,-5*sign,active and accent or white)
            stroke(a,cx+50,row+14-3*sign,5,5*sign,active and accent or white)
        end
        if available>=40 then
            local elapsed=clock(pos)
            local used=#elapsed*9+2
            box_text(a,elapsed,50,row,available,28,16,white,false)
            if available>=used+24+#clock(duration)*9 then
                box_text(a,'/  '..clock(duration),50+used,row,available-used,28,15,muted_text,false)
            end
        end
        local muted=mp.get_property_bool('mute')
        speaker(a,mute_x,row,muted)
        if extra then
            round_rect(a,mute_x+36,row+1,52,26,8,cc_field==speed_field and '494735' or inset)
            button(a,'speed',string.format('%g×',number('speed',1)),mute_x+36,row,52,function()
                set_menu(cc_field~=speed_field,speed_field)
            end)
            fullscreen_button(a,w-40,row)
        end
        if volume_open then
            card(a,popup.x,popup.y,popup.w,popup.h)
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
    if not showing_hint then stop_preview() end
    if cc_open then draw_cc_menu(a,mx,my)
    elseif bottom_visible and inside and not dragging and not volume_open and not image then
        local b=hit(mx,my)
        local tips={captions=(cc_copy['开关字幕'] or 'Captions')..'  Ctrl+S',['cc-menu']=(cc_copy['字幕设置'] or 'Captions')..'  Ctrl+Shift+S',speed=cc_copy['播放速度'] or 'Speed',fullscreen=cc_copy['全屏'] or 'Fullscreen'}
        if b and tips[b.id] then
            local len=math.min(w-8,b.id=='cc-menu' and 278 or b.id=='captions' and 228 or 122)
            local left=clamp(b.x+b.w/2-len/2,4,w-len-4)
            round_rect(a,left,h-bar-32,len,26,7,panel)
            box_text(a,tips[b.id],left,h-bar-32,len,26,14,white,true)
        end
    end
    if overlay.data ~= a.text or resized then
        overlay.data = a.text
        overlay:update()
    end
    if tick then if top_visible or bottom_visible then tick:resume() else tick:kill() end end
    -- Mouse regions and diagnostic geometry don't change on every seek or tick.
    local state = table.concat({width,height,dpi,bar,top_visible and 1 or 0,
        bottom_visible and 1 or 0,volume_open and 1 or 0,options.language,cc_open and (cc_field and cc_field.Key or 'menu') or '',cc_page,
        cc_jobs.Running and 1 or 0},':')
    if state == last_layout then return end
    last_layout = state
    mp.set_mouse_area(0, 0, width, height, 'hamster-watch')
    mp.set_mouse_area(0, bottom_visible and not cc_open and (h - bar) * dpi or 0, bottom_visible and width or 0, bottom_visible and height or 0, 'hamster-bottom')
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
mp.register_event('end-file', stop_preview)
mp.register_event('shutdown', function() stop_preview(); measure:remove(); overlay:remove() end)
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
    stop_preview()
    preview.path = preview.path or mp.get_property('path')
    set_menu(false,nil)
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
