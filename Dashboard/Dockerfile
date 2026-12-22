# Dashboard image: static files served by nginx

# Small nginx base image
FROM nginx:1.27-alpine

# Our nginx settings
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Website files
COPY index.html arm.html camera.html style.css live.js /usr/share/nginx/html/
COPY images/ /usr/share/nginx/html/images/

# Web port
EXPOSE 80

# Health check: is the page reachable?
HEALTHCHECK --interval=30s --timeout=3s CMD wget -q --spider http://localhost/ || exit 1
