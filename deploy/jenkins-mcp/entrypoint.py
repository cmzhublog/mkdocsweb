"""Load a mounted Jenkins token before starting the unmodified upstream server."""
import os
import runpy
import sys
from pathlib import Path

secret_file = os.environ.get('JENKINS_TOKEN_FILE', '/run/secrets/jenkins_token')
if Path(secret_file).is_file():
    os.environ['JENKINS_TOKEN'] = Path(secret_file).read_text().strip()
if os.environ.get('JENKINS_USER') and not os.environ.get('JENKINS_TOKEN'):
    sys.exit('JENKINS_USER is set but the mounted Jenkins token is empty.')
if os.geteuid() == 0:
    os.setgroups([])
    os.setgid(10001)
    os.setuid(10001)
sys.argv = ['server.py', '--http']
runpy.run_path('/app/server.py', run_name='__main__')
