process.on('uncaughtException', (err) => {
    console.error('Uncaught exception (keeping process alive):', err);
});

process.on('unhandledRejection', (reason) => {
    console.error('Unhandled promise rejection (keeping process alive):', reason);
});

const config = require('./lib/config');
const state = require('./lib/state');
const storeModule = require('./lib/store');
const utils = require('./lib/utils');
const socket = require('./lib/socket');
const routes = require('./lib/routes');

state.store = storeModule.loadStore();

(async () => {
    try {
        if (process.env.FIREBASE_DB_URL) {
            state.store = await storeModule.loadStoreWithFirebase();
        } else {
            state.store = storeModule.loadStore();
        }
    } catch (error) {
        console.error('Failed to load persistent store:', error);
        state.store = storeModule.loadStore();
    }

    if (!config.GROQ_MODEL && config.getGroqModel) {
        try {
            const model = await config.getGroqModel();
            config.GROQ_MODEL = model;
            console.log('Resolved Groq model:', model);
        } catch (error) {
            console.error('Failed to resolve Groq model:', error);
        }
    }

    if (state.store.commandPrefix) {
        config.PREFIX = state.store.commandPrefix;
        console.log('Command prefix set to:', config.PREFIX);
    }

    startBot();
})();

function startBot() {
    try {
        socket.startSock();

        const server = routes.createServerInstance();
        server.listen(config.PORT, () => {
            console.log('Health endpoint listening on port ' + config.PORT);
        });

        server.on('error', (err) => {
            if (err && err.code === 'EADDRINUSE') {
                console.error(`Port ${config.PORT} is already in use. Set PORT to a different value or free the port and retry.`);
                console.error('On Windows: run `netstat -ano | findstr :' + config.PORT + '` to find the PID, then `taskkill /PID <pid> /F` to stop it.');
                process.exit(1);
            }
            console.error('Server error:', err);
            process.exit(1);
        });
    } catch (error) {
        console.error('Bot start failed, retrying in 3 seconds:', error);
        setTimeout(() => startBot(), 3000);
    }
}
