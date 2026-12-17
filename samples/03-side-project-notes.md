# Side project: streaming data pipeline

Status: the Docker setup works locally. Kafka container keeps restarting on the laptop when memory is low, probably need to cap the heap.

Ideas
Add a small Grafana panel so people can see events per second.
Maybe rewrite the consumer in C# later, low priority.

TODO: cap Kafka heap size in docker-compose.yml
TODO: add a README section on how to run it in 3 commands
Need to push the cleaned-up repo to GitHub before 2027-01-20
Kagiso offered to test it on his Linux machine next week
Deadline for the demo video: 15/01

Questions
Should I use Redpanda instead of Kafka?
