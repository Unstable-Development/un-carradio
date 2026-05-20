local isRadioOpen      = false
local currentVolume    = Config.DefaultVolume
local fadeActive       = false
local soundActive      = false  -- true only while Config.SoundId exists in xsound
local QBCore           = exports['qb-core']:GetCoreObject()
-- Self-heal state: if xsound silently drops the sound we restart it automatically.
local currentStation   = nil  -- { url, volume } set when a station starts playing
local currentPlayedAt  = 0   -- GetGameTimer() ms when the station started
local lastHealTime     = 0   -- debounce: don't spam restarts
-- Live station tracking: persists when UI is closed so we can auto-advance
-- to the next track when the DJ's queue moves on.
local currentLiveMixer = nil  -- { mixerName } when tuned to a live DJ station

-- ============================================================
-- OPEN / CLOSE
-- ============================================================
local function closeRadio()
    if not isRadioOpen then return end
    isRadioOpen = false
    SetNuiFocus(false, false)
    SendNUIMessage({ action = 'close' })
    -- NOTE: audio intentionally keeps playing after UI close.
    -- Player can reopen to change station or stop.
end

local function openRadio()
    if isRadioOpen then closeRadio(); return end

    local ped = PlayerPedId()
    local veh = GetVehiclePedIsIn(ped, false)
    if veh == 0 then
        QBCore.Functions.Notify('You must be in a vehicle to use the car radio.', 'error', 3000)
        return
    end

    isRadioOpen = true
    SetNuiFocus(true, true)
    SendNUIMessage({
        action     = 'open',
        defaultVol = Config.DefaultVolume,
        presets    = Config.Presets,
    })
    TriggerServerEvent('un-carradio:getLiveStations')
end

-- ============================================================
-- KEYBIND
-- ============================================================
RegisterCommand('carradio', openRadio, false)
RegisterKeyMapping('carradio', 'Open Car Radio', 'keyboard', Config.OpenKey)

-- ============================================================
-- NUI CALLBACKS
-- ============================================================
RegisterNUICallback('close', function(_, cb)
    closeRadio()
    cb({})
end)

-- Player chose a station → play via xsound (non-positional)
RegisterNUICallback('playStation', function(data, cb)
    fadeActive    = false
    currentVolume = data.volume or Config.DefaultVolume
    exports.xsound:Destroy(Config.SoundId)
    exports.xsound:PlayUrl(Config.SoundId, data.url, currentVolume, false, {})
    -- Prevent xsound from auto-destroying soundInfo when the track ends naturally.
    -- xsound has a race between its two end-callbacks (events/onEnd vs data_status/finished):
    -- if onEnd fires first it nils soundInfo, then data_status skips xSound:songStopPlaying,
    -- leaving soundActive=true with a dead sound → setVolume spam crash.
    -- destroyOnFinish=false means we control cleanup; our xSound:songStopPlaying handler
    -- still fires and sets soundActive=false when the track ends.
    exports.xsound:destroyOnFinish(Config.SoundId, false)
    soundActive      = true
    currentStation   = { url = data.url, volume = currentVolume }
    currentPlayedAt  = GetGameTimer()
    cb({})
    -- Seek to sync with the DJ's current playback position.
    -- We wait 1.5s to give xsound's NUI audio element time to load before seeking.
    local elapsed = data.elapsed
    if elapsed and elapsed > 1 then
        CreateThread(function()
            Wait(1500)
            -- Guard: setTimeStamp has no nil check in xsound.  If the user
            -- switches station in the 1.5s window, the old sound is destroyed
            -- and soundInfo is nil — setTimeStamp would crash without this.
            if exports.xsound:soundExists(Config.SoundId) then
                exports.xsound:setTimeStamp(Config.SoundId, elapsed)
            end
        end)
    end
end)

RegisterNUICallback('stopStation', function(_, cb)
    exports.xsound:Destroy(Config.SoundId)
    soundActive      = false
    currentStation   = nil
    currentPlayedAt  = 0
    currentLiveMixer = nil
    cb({})
end)

RegisterNUICallback('pauseStation', function(_, cb)
    -- Guard: Pause has no nil check in xsound; if the track ended naturally
    -- before the NUI updates, soundInfo is nil and Pause would crash.
    if exports.xsound:soundExists(Config.SoundId) then
        exports.xsound:Pause(Config.SoundId)
    end
    cb({})
end)

RegisterNUICallback('resumeStation', function(_, cb)
    if exports.xsound:soundExists(Config.SoundId) then
        exports.xsound:Resume(Config.SoundId)
    end
    cb({})
end)

RegisterNUICallback('setVolume', function(data, cb)
    currentVolume = data.volume
    if soundActive then exports.xsound:setVolume(Config.SoundId, currentVolume) end
    cb({})
end)

RegisterNUICallback('getLiveStations', function(_, cb)
    TriggerServerEvent('un-carradio:getLiveStations')
    cb({})
end)

-- ============================================================
-- LIVE STATION TUNE TRACKING (for mic channel subscription)
-- When the player tunes in to a live mixer deck, notify the
-- server so it can add them to the DJ's pma-voice mic channel.
-- ============================================================
RegisterNUICallback('tuneLiveStation', function(data, cb)
    currentLiveMixer = { mixerName = data.mixerName }
    TriggerServerEvent('un-carradio:tuneLive', { mixerName = data.mixerName, tuned = true })
    cb({})
end)

RegisterNUICallback('leaveLiveStation', function(data, cb)
    currentLiveMixer = nil
    TriggerServerEvent('un-carradio:tuneLive', { mixerName = data.mixerName, tuned = false })
    cb({})
end)

-- F key is intercepted by the NUI browser; this callback closes the radio
-- AND natively tasks the ped to leave the vehicle in one press.
RegisterNUICallback('exitVehicleAndClose', function(_, cb)
    closeRadio()
    local ped = PlayerPedId()
    local veh = GetVehiclePedIsIn(ped, false)
    if veh ~= 0 then
        TaskLeaveVehicle(ped, veh, 0)
    end
    cb({})
end)

-- ============================================================
-- SERVER → CLIENT
-- ============================================================
RegisterNetEvent('un-carradio:receiveLiveStations', function(stations)
    if isRadioOpen then
        SendNUIMessage({ action = 'updateLiveStations', stations = stations })
    end
    -- Auto-advance: if the player is currently tuned to a live DJ station
    -- and the DJ's queue has moved on to a new track URL, restart audio
    -- automatically — even if the car radio UI is closed.
    if currentLiveMixer and currentStation then
        for _, station in ipairs(stations) do
            if station.name == currentLiveMixer.mixerName
               and station.url ~= currentStation.url then
                -- Update cache immediately to prevent double-trigger
                -- from subsequent heartbeat re-fetches.
                currentStation  = { url = station.url, volume = currentVolume }
                currentPlayedAt = GetGameTimer()
                SendNUIMessage({
                    action    = 'autoTuneLiveStation',
                    mixerName = station.name,
                    url       = station.url,
                    name      = station.name,
                    title     = station.title or '',
                    elapsed   = station.elapsed or 0,
                })
                break
            end
        end
    end
end)

-- A mixer went on or off air — refresh if radio UI is open OR if the
-- player is currently playing a live station (UI may be closed).
RegisterNetEvent('un-carradio:liveStationsChanged', function()
    if isRadioOpen or currentLiveMixer then
        TriggerServerEvent('un-carradio:getLiveStations')
    end
end)

-- ============================================================
-- AUTO-ADVANCE: notify NUI when a track finishes naturally
-- ============================================================
AddEventHandler('xSound:songStopPlaying', function(id)
    if id == Config.SoundId then
        soundActive = false
        SendNUIMessage({ action = 'trackEnded' })
    end
end)

-- ============================================================
-- VEHICLE MONITOR + DISTANCE FADE
-- Self-contained polling; does not depend on baseevents.
-- ============================================================
do
    local wasInVehicle = false
    local lastVehicle  = 0
    local exitCoords   = nil
    local MAX_DIST     = 22.0   -- units (~22 m) at which audio is fully gone

    CreateThread(function()
        while true do
            Wait(300)
            local ped    = PlayerPedId()
            local curVeh = GetVehiclePedIsIn(ped, false)
            local inVeh  = curVeh ~= 0

            if inVeh then
                lastVehicle = curVeh
                -- Cancel fade when back in any vehicle
                if fadeActive then
                    fadeActive = false
                    if soundActive then exports.xsound:setVolume(Config.SoundId, currentVolume) end
                end
            end

            -- Transition: was in → now out
            if wasInVehicle and not inVeh then
                if isRadioOpen then closeRadio() end
                exitCoords = DoesEntityExist(lastVehicle) and GetEntityCoords(lastVehicle) or nil
                if exitCoords then
                    fadeActive = true
                else
                    exports.xsound:Destroy(Config.SoundId)
                    soundActive = false
                end
            end

            -- If the source vehicle was garaged or deleted while the fade was active,
            -- cut the audio immediately instead of leaving it playing indefinitely.
            if fadeActive and lastVehicle ~= 0 and not DoesEntityExist(lastVehicle) then
                exports.xsound:Destroy(Config.SoundId)
                soundActive = false
                fadeActive  = false
                exitCoords  = nil
                lastVehicle = 0
            end

            -- Run fade step (squared curve: drops off fast, silent well before MAX_DIST)
            if fadeActive and exitCoords then
                local dist     = #(GetEntityCoords(ped) - exitCoords)
                local linear   = math.max(0.0, 1.0 - dist / MAX_DIST)
                local fadedVol = currentVolume * (linear * linear)
                if fadedVol < 0.02 then
                    exports.xsound:Destroy(Config.SoundId)
                    soundActive = false
                    fadeActive  = false
                    exitCoords  = nil
                elseif soundActive then
                    exports.xsound:setVolume(Config.SoundId, fadedVol)
                end
            end

            -- Self-heal: detect when xsound silently loses the sound while we
            -- still expect it to be playing (soundActive=true but soundExists=false).
            -- Debounced to avoid spam-restarting during intentional teardown.
            if soundActive and currentStation and not exports.xsound:soundExists(Config.SoundId) then
                local now = GetGameTimer()
                if now - lastHealTime > 5000 then
                    lastHealTime   = now
                    local elapsed  = math.floor((now - currentPlayedAt) / 1000)
                    exports.xsound:PlayUrl(Config.SoundId, currentStation.url, currentStation.volume, false, {})
                    exports.xsound:destroyOnFinish(Config.SoundId, false)
                    if elapsed > 1 then
                        CreateThread(function()
                            Wait(1500)
                            if exports.xsound:soundExists(Config.SoundId) then
                                exports.xsound:setTimeStamp(Config.SoundId, elapsed)
                            end
                        end)
                    end
                end
            end

            wasInVehicle = inVeh
        end
    end)
end

-- ============================================================
-- ESC KEY — close UI
-- ============================================================
CreateThread(function()
    while true do
        Wait(0)
        if isRadioOpen and IsControlJustPressed(0, 200) then
            closeRadio()
        end
    end
end)

-- ============================================================
-- DJ MIC CHANNEL — server puts us on pma-voice channel when
-- the DJ at the tuned-in mixer is broadcasting.
-- ============================================================
RegisterNetEvent('un-carradio:micOnAir', function(data)
    -- Forward to NUI so the LCD can show the VOICE indicator
    if isRadioOpen then
        SendNUIMessage({ action = 'micOnAir', mixerName = data.mixerName, active = data.active })
    end
end)
