fx_version 'cerulean'
game 'gta5'
lua54 'yes'

dependencies {
    'xsound',
    'qb-core',
    'pma-voice',
}

author 'UN'
description 'UN Car Radio - Tune into live DJ broadcasts & custom streams while driving'
version '1.0.0'

shared_scripts {
    'config.lua',
}

client_scripts {
    'client/client.lua',
}

server_scripts {
    'server/server.lua',
}

ui_page 'html/index.html'

files {
    'html/index.html',
    'html/style.css',
    'html/script.js',
}
