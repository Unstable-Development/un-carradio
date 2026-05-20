local liveStations = {}  -- [key] = { name, deck, url }

-- ============================================================
-- MIC CHANNEL TRACKING
-- When a DJ opens their mic on un-dj, car-radio listeners who
-- are currently tuned to that mixer's live station are added to
-- the same pma-voice radio channel so they can hear the DJ.
-- ============================================================
local activeMicChannels = {}  -- [mixerName] = pma-voice channel number
local liveListeners     = {}  -- [source]    = mixerName (what they're tuned to)

-- DJ mic came online
AddEventHandler('un-dj:micChannelActive', function(mixerIdx, channel, mixerName)
    activeMicChannels[mixerName] = channel
    -- Add all currently tuned listeners
    for src, name in pairs(liveListeners) do
        if name == mixerName then
            exports['pma-voice']:setPlayerRadio(tonumber(src), channel)
        end
    end
    -- Tell all clients to show the VOICE indicator if they're on this station
    TriggerClientEvent('un-carradio:micOnAir', -1, { mixerName = mixerName, active = true })
end)

-- DJ mic went offline
AddEventHandler('un-dj:micChannelInactive', function(mixerIdx, mixerName)
    local channel = activeMicChannels[mixerName]
    activeMicChannels[mixerName] = nil
    -- Remove all tuned listeners from the pma-voice channel
    if channel then
        for src, name in pairs(liveListeners) do
            if name == mixerName then
                exports['pma-voice']:setPlayerRadio(tonumber(src), 0)
            end
        end
    end
    TriggerClientEvent('un-carradio:micOnAir', -1, { mixerName = mixerName, active = false })
end)

-- Client tuned in to a live mixer station
RegisterServerEvent('un-carradio:tuneLive', function(data)
    local src      = tonumber(source)
    local prevName = liveListeners[src]

    -- Leave previous mic channel if applicable
    if prevName and activeMicChannels[prevName] then
        exports['pma-voice']:setPlayerRadio(src, 0)
    end

    if data.tuned and data.mixerName then
        liveListeners[src] = data.mixerName
        -- Join mic channel immediately if the DJ is already broadcasting
        local ch = activeMicChannels[data.mixerName]
        if ch then
            exports['pma-voice']:setPlayerRadio(src, ch)
        end
    else
        liveListeners[src] = nil
    end
end)

-- Clean up on disconnect
AddEventHandler('playerDropped', function()
    local src = tonumber(source)
    local name = liveListeners[src]
    if name and activeMicChannels[name] then
        exports['pma-voice']:setPlayerRadio(src, 0)
    end
    liveListeners[src] = nil
end)

-- ============================================================
-- un-dj integration
-- These server-local events are fired by un-dj/server/server.lua
-- whenever a mixer deck goes on or off air.
-- ============================================================
AddEventHandler('un-carradio:stationOnAir', function(data)
    local key = data.mixerName .. '-' .. data.deck
    liveStations[key] = { name = data.mixerName, deck = data.deck, url = data.url, title = data.title or '', startedAt = os.time() }
    TriggerClientEvent('un-carradio:liveStationsChanged', -1)
end)

AddEventHandler('un-carradio:stationOffAir', function(data)
    local key = data.mixerName .. '-' .. data.deck
    liveStations[key] = nil
    TriggerClientEvent('un-carradio:liveStationsChanged', -1)
end)

-- ============================================================
-- Client → Server: send current live station list
-- ============================================================
RegisterServerEvent('un-carradio:getLiveStations', function()
    local src    = source
    local result = {}
    for _, station in pairs(liveStations) do
        table.insert(result, { name = station.name, deck = station.deck, url = station.url, title = station.title or '', elapsed = os.time() - (station.startedAt or os.time()) })
    end
    TriggerClientEvent('un-carradio:receiveLiveStations', src, result)
end)

-- ============================================================
-- HEARTBEAT — nudge all clients every 45 s so their elapsed
-- time stays accurate if they keep the radio UI open.
-- Also triggers the un-carradio client self-heal path for
-- players whose audio silently dropped.
-- ============================================================
CreateThread(function()
    while true do
        Wait(45000)
        if next(liveStations) then
            TriggerClientEvent('un-carradio:liveStationsChanged', -1)
        end
    end
end)
