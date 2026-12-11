FROM m.daocloud.io/docker.io/library/nginx:1.31.10-alpine-perl
LABEL authors="lizhuo"

COPY deploy/a.conf /etc/nginx/conf.d/a.conf

COPY dist /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
