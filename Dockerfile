FROM docker.io/cloudflare/sandbox:0.6.7

# Install minimal LaTeX and required packages
RUN apt-get update && apt-get install -y \
    texlive-latex-base \
    texlive-fonts-recommended \
    git \
    && rm -rf /var/lib/apt/lists/*

# Required during local development to access exposed ports
EXPOSE 8080
