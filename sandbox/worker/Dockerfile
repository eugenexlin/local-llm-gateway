FROM python:3.12-slim

COPY runner.py /usr/local/bin/runner.py
RUN chown root:root /usr/local/bin/runner.py && chmod 0555 /usr/local/bin/runner.py

USER 65534:65534
WORKDIR /tmp

ENTRYPOINT ["python3", "-I", "/usr/local/bin/runner.py"]
