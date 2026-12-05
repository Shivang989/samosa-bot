module.exports = {
  apps: [
    {
      name: "samosa-bot",
      script: "./dist/index.js",
      cwd: __dirname,
      node_args: "--expose-gc",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "380M",
      exp_backoff_restart_delay: 1000,
      max_restarts: 50,
      min_uptime: "15s",
      kill_timeout: 6000,
      out_file: "./logs/pm2.out.log",
      error_file: "./logs/pm2.err.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
      env: {
        NODE_ENV: "production",
        SAMOSA_PM2_MANAGED: "1"
      }
    }
  ]
};
